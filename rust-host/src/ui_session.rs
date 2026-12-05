use serde_json::{json,Value};
use std::{collections::HashMap,time::{Duration,Instant,SystemTime,UNIX_EPOCH}};
fn now_ms()->u128{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()}

struct Session{revision:u64,state:Value,seen:Instant,pending:Vec<Value>,results:Vec<Value>}
#[derive(Default)]
pub struct UiSessions{sessions:HashMap<String,Session>}
impl UiSessions{
 pub fn sync(&mut self,payload:&Value)->Result<Value,String>{
  let id=payload["id"].as_str().ok_or("Session ID required")?;
  if id.len()>80||!id.bytes().all(|c|c.is_ascii_alphanumeric()||c==b'-'){return Err("Invalid session ID".into());}
  let revision=payload["revision"].as_u64().ok_or("Session revision required")?;
  if !payload["state"].is_object()||payload["state"].to_string().len()>300000{return Err("Session state exceeds bounds".into());}
  self.sessions.retain(|_,s|s.seen.elapsed()<Duration::from_secs(60));
  if !self.sessions.contains_key(id)&&self.sessions.len()>=8{return Err("Maximum 8 connected UI sessions".into());}
  let s=self.sessions.entry(id.into()).or_insert(Session{revision,state:json!({}),seen:Instant::now(),pending:vec![],results:vec![]});
  if revision<s.revision{return Err("Stale session synchronization".into());}
  s.revision=revision;s.state=payload["state"].clone();s.seen=Instant::now();
  if let Some(results)=payload["completed"].as_array(){if results.len()>10{return Err("Too many session results".into());}for r in results{if r.to_string().len()>30000000{return Err("Session result exceeds bounds".into());}
   if s.pending.iter().any(|p|p["id"]==r["id"]){s.pending.retain(|p|p["id"]!=r["id"]);s.results.push(r.clone());}}while s.results.len()>5||s.results.iter().map(|v|v.to_string().len()).sum::<usize>()>32000000{s.results.remove(0);}}
  Ok(json!({"requests":s.pending}))
 }
 pub fn inspect(&self,payload:&Value,catalog:Value)->Result<Value,String>{
  if let Some(id)=payload["session"].as_str(){let s=self.sessions.get(id).ok_or("Unknown UI session")?;let request=payload["request"].as_str();let result=request.and_then(|id|s.results.iter().find(|r|r["id"]==id).cloned()).or_else(||request.and_then(|id|s.pending.iter().find(|r|r["id"]==id).map(|r|json!({"id":id,"status":if now_ms()>r["expiresAt"].as_u64().unwrap_or(0) as u128{"unconfirmed"}else{"pending"},"note":"Await browser acknowledgment. Do not infer completion or retry a potentially applied action."}))));return Ok(json!({"session":id,"revision":s.revision,"online":s.seen.elapsed()<Duration::from_secs(15),"state":s.state,"result":result,"commands":catalog}));}
  Ok(json!({"sessions":self.sessions.iter().map(|(id,s)|json!({"session":id,"revision":s.revision,"online":s.seen.elapsed()<Duration::from_secs(15),"state":s.state})).collect::<Vec<_>>(),"commands":catalog}))
 }
 pub fn queue(&mut self,payload:&Value,catalog:&Value)->Result<Value,String>{
  let s=self.sessions.get_mut(payload["session"].as_str().ok_or("Session required")?).ok_or("Unknown UI session")?;
  if s.seen.elapsed()>Duration::from_secs(15){return Err("UI session offline; open the app before issuing live view actions".into());}
  if payload["expectedRevision"].as_u64()!=Some(s.revision){return Err("Stale session revision; inspect current session".into());}
  if !s.pending.is_empty(){return Err("A session action is pending; inspect its result first".into());}
  let command=&payload["command"];if !catalog.as_array().unwrap().iter().any(|c|c["name"]==command["type"]){return Err("Unsupported named session action".into());}
  if command.to_string().len()>20000000{return Err("Session command exceeds bounds".into());}
  let id=uuid::Uuid::new_v4().to_string();s.pending.push(json!({"id":id,"expectedRevision":s.revision,"command":command,"expiresAt":now_ms()+10000}));Ok(json!({"request":id,"status":"queued","note":"Inspect this session/request for completion. Queued does not mean applied."}))
 }
}
#[cfg(test)]mod tests{
 use super::*;
 #[test]fn pending_actions_repeat_until_acknowledged_and_stale_edits_fail(){let mut hub=UiSessions::default();let catalog=json!([{"name":"workspace.open"}]);hub.sync(&json!({"id":"browser-1","revision":1,"state":{}})).unwrap();assert!(hub.queue(&json!({"session":"browser-1","expectedRevision":0,"command":{"type":"workspace.open"}}),&catalog).is_err());let q=hub.queue(&json!({"session":"browser-1","expectedRevision":1,"command":{"type":"workspace.open","payload":{"name":"Canvas"}}}),&catalog).unwrap();for _ in 0..2{assert_eq!(hub.sync(&json!({"id":"browser-1","revision":1,"state":{}})).unwrap()["requests"].as_array().unwrap().len(),1);}let result=json!({"id":q["request"],"status":"applied","revision":2});assert!(hub.sync(&json!({"id":"browser-1","revision":2,"state":{},"completed":[result]})).unwrap()["requests"].as_array().unwrap().is_empty());assert_eq!(hub.inspect(&json!({"session":"browser-1","request":q["request"]}),catalog).unwrap()["result"]["status"],"applied");}
}
