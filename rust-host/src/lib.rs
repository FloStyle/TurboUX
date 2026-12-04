pub mod assets;
pub mod http;
pub mod live;
pub mod migrate;
pub mod store;
pub mod ui_session;
use rquickjs::{Context, Function, Runtime};
use serde_json::Value;
use std::time::{Duration, Instant};

/// Executes only the compiled-in domain bundle; requests are JSON values, never code.
pub fn domain(operation: &str, input: &Value) -> Result<Value, String> {
    if ![
        "validate",
        "command",
        "skill",
        "preset",
        "selection",
        "builder.request",
    ]
    .contains(&operation)
    {
        return Err("Unsupported domain operation".into());
    }
    let text = serde_json::to_string(input).map_err(|e| e.to_string())?;
    if text.len() > 2 * 1024 * 1024 {
        return Err("Domain input exceeds 2 MiB".into());
    }
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(64 * 1024 * 1024);
    runtime.set_max_stack_size(1024 * 1024);
    let deadline = Instant::now() + Duration::from_secs(2);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    let output: String = context
        .with(|ctx| -> rquickjs::Result<String> {
            ctx.eval::<(), _>(include_str!("domain.js"))?;
            let call: Function = ctx.globals().get("turbouiDomain")?;
            call.call((operation, text))
        })
        .map_err(|e| format!("Domain engine refused request: {e}"))?;
    let reply: Value = serde_json::from_str(&output).map_err(|e| e.to_string())?;
    if reply["ok"] == true {
        Ok(reply["value"].clone())
    } else {
        Err(reply["error"]
            .as_str()
            .unwrap_or("Invalid domain request")
            .into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn example() -> Value {
        serde_json::from_str(include_str!("../../examples/pause-settings.json")).unwrap()
    }
    #[test]
    fn embedded_shared_validator_accepts_existing_project_and_rejects_bad_links() {
        let raw = example();
        assert_eq!(domain("validate", &raw).unwrap(), raw);
        let mut invalid = raw.clone();
        invalid["start"] = json!("missing");
        assert!(domain("validate", &invalid).is_err());
    }
    #[test]
    fn revisioned_command_runs_without_node_and_preserves_baseline() {
        let raw = example();
        let current = json!({"working":raw,"baseline":raw,"revision":4,"editor":{"positions":{}}});
        let command = json!({"type":"screen.patch","expectedRevision":4,"origin":"assistant","summary":"Rename","payload":{"screen":current["working"]["start"],"fields":{"title":"Rust shared engine"}}});
        let next = domain("command", &json!({"current":current,"command":command})).unwrap();
        assert_eq!(next["revision"], 5);
        let mut stale = command.clone();
        stale["expectedRevision"] = json!(3);
        assert!(
            domain("command", &json!({"current":current,"command":stale}))
                .unwrap_err()
                .contains("Stale revision")
        );
        assert!(domain("eval", &json!("anything")).is_err());
    }
}
