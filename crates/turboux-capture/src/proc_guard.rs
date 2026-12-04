//! Ties a child process tree to this process, and stops that tree by its handle.
//!
//! This is the only module with unsafe code. Why: the standard library has no API for a Windows
//! job object or for the Linux parent-death signal, and both are OS calls. What each does:
//!
//! - Windows: the child goes into a new job object with `KILL_ON_JOB_CLOSE`. The process tree of
//!   the child (renderer, GPU and utility processes) is in the same job. When this process ends
//!   for any reason (crash, kill), the OS closes the job handle and stops the whole tree.
//!   [`Guard::kill_tree`] stops the tree with `TerminateJobObject`: no PID lookup, no image name.
//!   An optional memory limit for the whole job stops a page that grows without end.
//! - Linux: the child gets its own process group and the parent-death signal `SIGKILL`.
//!   [`Guard::kill_tree`] sends `SIGKILL` to that process group only. The parent-death signal
//!   fires when the spawning THREAD ends: the browser module spawns from a thread that lives as
//!   long as the browser.
//! - Other systems: no watchdog; [`Guard::kill_tree`] stops the child only.
//!
//! Known gap (Windows): the child is assigned to the job just after the spawn returns. A process
//! that the browser starts in that window of some microseconds is not in the job. The browser
//! starts its helpers later (after it reads its profile), so the window is not reached in
//! practice; a helper outside the job still ends when the browser IPC closes.

#![allow(unsafe_code)]

use std::process::{Child, Command};

/// The OS link between this process and one child process tree.
#[derive(Debug)]
pub(crate) struct Guard {
    #[cfg(windows)]
    job: usize,
    #[cfg(not(windows))]
    pid: u32,
}

/// Sets the spawn options that the guard needs. Call before `spawn`.
pub(crate) fn prepare(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: a console child of a GUI host must not open a console window.
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // SAFETY: the closure runs in the child between fork and exec. It calls only `prctl`,
        // which is async-signal-safe, and allocates nothing.
        unsafe {
            cmd.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
}

impl Guard {
    /// Links a spawned child. `memory_limit` (bytes) caps the committed memory of the whole tree
    /// (Windows only; ignored elsewhere). Fails when the OS refuses the job object.
    #[cfg(windows)]
    pub(crate) fn attach(child: &Child, memory_limit: Option<u64>) -> Result<Guard, String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        // SAFETY: CreateJobObjectW with null attributes and a null name creates an unnamed job
        // and returns its handle or null. The handle is owned by the Guard and closed in Drop.
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(format!(
                "CreateJobObject: {}",
                std::io::Error::last_os_error()
            ));
        }
        let guard = Guard { job: job as usize };
        // SAFETY: the structure is plain data; all zero is a valid "no limit" value.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Some(limit) = memory_limit {
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
            info.JobMemoryLimit = usize::try_from(limit).unwrap_or(usize::MAX);
        }
        let size = u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
            .unwrap_or(u32::MAX);
        // SAFETY: `job` is a valid job handle; the pointer and the size describe `info`, which
        // lives until the call returns.
        let ok = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                size,
            )
        };
        if ok == 0 {
            return Err(format!(
                "SetInformationJobObject: {}",
                std::io::Error::last_os_error()
            ));
        }
        // SAFETY: both handles are valid: the job above and the process handle that `child`
        // owns (it stays open while `child` lives).
        let ok = unsafe { AssignProcessToJobObject(job, child.as_raw_handle()) };
        if ok == 0 {
            let e = std::io::Error::last_os_error();
            drop(guard);
            return Err(format!("AssignProcessToJobObject: {e}"));
        }
        Ok(guard)
    }

    /// Links a spawned child (process group set by [`prepare`]).
    #[cfg(not(windows))]
    pub(crate) fn attach(child: &Child, _memory_limit: Option<u64>) -> Result<Guard, String> {
        Ok(Guard { pid: child.id() })
    }

    /// Stops every process of the tree. Never fails: a tree that is already gone is the goal.
    #[cfg(windows)]
    pub(crate) fn kill_tree(&self) {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        // SAFETY: `self.job` is the job handle that this Guard owns and has not closed.
        unsafe {
            TerminateJobObject(self.job as windows_sys::Win32::Foundation::HANDLE, 1);
        }
    }

    /// Stops every process of the tree. Never fails: a tree that is already gone is the goal.
    #[cfg(target_os = "linux")]
    pub(crate) fn kill_tree(&self) {
        if let Ok(pgid) = i32::try_from(self.pid) {
            if pgid > 1 {
                // SAFETY: `kill` with a negative PID signals the process group that `prepare`
                // made for the child (its PGID is the child PID); no memory is touched.
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
            }
        }
    }

    /// Stops the child (no process group support on this system).
    #[cfg(all(not(windows), not(target_os = "linux")))]
    pub(crate) fn kill_tree(&self) {
        let _ = self.pid;
    }
}

#[cfg(windows)]
impl Drop for Guard {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this Guard and closed once, here. With
        // KILL_ON_JOB_CLOSE this also stops a tree that is still running.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(
                self.job as windows_sys::Win32::Foundation::HANDLE,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn long_child() -> Command {
        #[cfg(windows)]
        {
            let mut c = Command::new("ping");
            c.args(["-n", "60", "127.0.0.1"]);
            c
        }
        #[cfg(not(windows))]
        {
            let mut c = Command::new("sleep");
            c.arg("60");
            c
        }
    }

    fn wait_exit(child: &mut Child) -> bool {
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_secs(10) {
            if let Ok(Some(_)) = child.try_wait() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn kill_tree_stops_the_child() {
        let mut cmd = long_child();
        cmd.stdout(std::process::Stdio::null());
        prepare(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let guard = Guard::attach(&child, Some(512 << 20)).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        guard.kill_tree();
        assert!(wait_exit(&mut child), "the child must stop");
    }

    #[cfg(windows)]
    #[test]
    fn dropping_the_guard_stops_the_child() {
        let mut cmd = long_child();
        cmd.stdout(std::process::Stdio::null());
        prepare(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let guard = Guard::attach(&child, None).unwrap();
        drop(guard);
        assert!(wait_exit(&mut child), "closing the job must stop the child");
    }
}
