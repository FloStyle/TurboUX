//! Server-sent events: `GET /api/live/<id>/events` (revision changes, presence, job state), in
//! addition to the pulse.
//!
//! Authentication. `EventSource` cannot set a header, and a long-lived secret in a URL ends in
//! logs, the browser history and `Referer` headers. So the client first asks for a ticket with
//! an authenticated `POST /api/live/<id>/events/ticket`; the answer is a random ticket that is
//! valid for one project, one use and [`TICKET_TTL`]. The stream URL carries the ticket. A
//! client that can set headers (a tool) may open the stream with its key header instead. The
//! ticket keeps the user of the POST, so the stream runs as that user.
//!
//! Flow control. Writers publish to a bounded broadcast channel and never wait. A client that
//! falls more than [`QUEUE`] events behind is dropped (its stream ends with a `drop` event);
//! it reconnects and reads the current state. A comment line is sent every [`HEARTBEAT`], so a
//! proxy keeps the connection open and a dead client is found.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use tokio::sync::broadcast;
use turboux_core::json::Json;

use crate::identity::User;
use crate::obj;

/// Events kept for a slow client before it is dropped.
pub const QUEUE: usize = 64;
/// Time between two heartbeat comments.
pub const HEARTBEAT: Duration = Duration::from_secs(15);
/// Time between two checks of the disk revisions (changes by other programs).
pub const POLL: Duration = Duration::from_secs(2);
/// Life of a ticket.
pub const TICKET_TTL: Duration = Duration::from_secs(60);
/// Tickets kept at most (a flood of POSTs cannot grow the table without bound).
pub const MAX_TICKETS: usize = 1024;

/// One event of a project.
#[derive(Clone, Debug)]
pub struct Event {
    /// Event name (`revision`, `presence`, `job`).
    pub name: &'static str,
    /// Data (one JSON line).
    pub data: Json,
}

impl Event {
    /// The event in the wire format: `event: <name>` and one `data:` line.
    pub fn frame(&self) -> Bytes {
        Bytes::from(format!(
            "event: {}\ndata: {}\n\n",
            self.name,
            crate::tree::text(&self.data)
        ))
    }
}

#[derive(Debug)]
struct Ticket {
    project: String,
    user: User,
    made: Instant,
}

/// Channels and tickets of every project.
#[derive(Debug, Default)]
pub struct Hub {
    channels: Mutex<HashMap<String, broadcast::Sender<Event>>>,
    tickets: Mutex<HashMap<String, Ticket>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Hub {
    fn sender(&self, project: &str) -> broadcast::Sender<Event> {
        lock(&self.channels)
            .entry(project.to_owned())
            .or_insert_with(|| broadcast::channel(QUEUE).0)
            .clone()
    }

    /// Publishes an event; never waits (no subscriber: the event is dropped).
    pub fn publish(&self, project: &str, event: Event) {
        let _ = self.sender(project).send(event);
    }

    /// A receiver of the events of a project.
    pub fn subscribe(&self, project: &str) -> broadcast::Receiver<Event> {
        self.sender(project).subscribe()
    }

    /// Count of open streams of a project.
    pub fn listeners(&self, project: &str) -> usize {
        lock(&self.channels)
            .get(project)
            .map_or(0, broadcast::Sender::receiver_count)
    }

    /// A new single-use ticket for a project and a user.
    pub fn ticket(&self, project: &str, user: User) -> String {
        let value = format!(
            "t-{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut t = lock(&self.tickets);
        t.retain(|_, x| x.made.elapsed() < TICKET_TTL);
        if t.len() >= MAX_TICKETS {
            // The oldest ticket goes first: a flood cannot lock out new clients for long.
            if let Some(oldest) = t.iter().min_by_key(|(_, x)| x.made).map(|(k, _)| k.clone()) {
                t.remove(&oldest);
            }
        }
        t.insert(
            value.clone(),
            Ticket {
                project: project.to_owned(),
                user,
                made: Instant::now(),
            },
        );
        value
    }

    /// Takes a ticket: the user when the ticket exists, is fresh and names this project. A
    /// ticket works once, whatever the result.
    pub fn redeem(&self, project: &str, value: &str) -> Option<User> {
        let t = lock(&self.tickets).remove(value)?;
        (t.project == project && t.made.elapsed() < TICKET_TTL).then_some(t.user)
    }
}

/// The body of an event stream: a first `hello` event, then the events of `rx` and of the
/// revision poll, with heartbeat comments. Ends when the client lags, or when `stop` turns true.
pub fn stream(
    mut rx: broadcast::Receiver<Event>,
    hello: Json,
    poll: impl Fn() -> Option<Json> + Send + Sync + 'static,
    mut stop: tokio::sync::watch::Receiver<bool>,
) -> impl futures_util::Stream<Item = Result<Bytes, Infallible>> + Send + 'static {
    let (tx, out) = tokio::sync::mpsc::channel::<Bytes>(4);
    tokio::spawn(async move {
        let first = Event {
            name: "hello",
            data: hello,
        };
        let mut last_revisions: Option<Json> = first.data.get("revisions").cloned();
        if tx.send(first.frame()).await.is_err() {
            return;
        }
        let mut beat = tokio::time::interval(HEARTBEAT);
        beat.tick().await;
        let mut check = tokio::time::interval(POLL);
        check.tick().await;
        let poll = Arc::new(poll);
        loop {
            let frame = tokio::select! {
                got = rx.recv() => match got {
                    Ok(ev) => {
                        if ev.name == "revision" {
                            last_revisions = ev.data.get("revisions").cloned();
                        }
                        ev.frame()
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        let ev = Event { name: "drop", data: obj! { "reason" => "slow client", "missed" => n } };
                        let _ = tx.send(ev.frame()).await;
                        break;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
                _ = beat.tick() => Bytes::from_static(b": heartbeat\n\n"),
                _ = check.tick() => {
                    let p = poll.clone();
                    let now = tokio::task::spawn_blocking(move || p()).await.ok().flatten();
                    match now {
                        Some(rev) if Some(rev.get("revisions")) != Some(last_revisions.as_ref()) => {
                            last_revisions = rev.get("revisions").cloned();
                            Event { name: "revision", data: rev }.frame()
                        }
                        _ => continue,
                    }
                }
                () = async { let _ = stop.wait_for(|v| *v).await; } => break,
            };
            if tx.send(frame).await.is_err() {
                break;
            }
        }
    });
    futures_util::stream::unfold(out, |mut out| async move {
        out.recv().await.map(|b| (Ok(b), out))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::identity::Role;

    fn user() -> User {
        User {
            id: "u".into(),
            name: "U".into(),
            roles: vec![Role::Viewer],
        }
    }

    #[test]
    fn tickets_work_once_for_one_project() {
        let hub = Hub::default();
        let t = hub.ticket("p", user());
        assert!(hub.redeem("q", &t).is_none(), "another project");
        assert!(hub.redeem("p", &t).is_none(), "used once already");
        let t = hub.ticket("p", user());
        assert!(hub.redeem("p", &t).is_some());
        assert!(hub.redeem("p", &t).is_none());
        assert!(hub.redeem("p", "t-forged").is_none());
    }

    #[test]
    fn the_ticket_table_is_bounded() {
        let hub = Hub::default();
        for _ in 0..(MAX_TICKETS + 10) {
            hub.ticket("p", user());
        }
        assert!(lock(&hub.tickets).len() <= MAX_TICKETS);
    }

    #[test]
    fn a_publish_never_waits() {
        let hub = Hub::default();
        let mut rx = hub.subscribe("p");
        for i in 0..(QUEUE as u64 * 3) {
            hub.publish(
                "p",
                Event {
                    name: "revision",
                    data: obj! { "n" => i },
                },
            );
        }
        assert!(matches!(
            rx.try_recv(),
            Err(broadcast::error::TryRecvError::Lagged(_))
        ));
    }
}
