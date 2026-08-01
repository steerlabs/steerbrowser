use std::ffi::c_void;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use napi::{Error, JsFunction, JsUnknown, Result};
use napi_derive::napi;
use once_cell::sync::Lazy;

extern "C" {
    fn steer_budget_current_isolate() -> *mut c_void;
    fn steer_budget_terminate_execution(isolate: *mut c_void);
    fn steer_budget_cancel_termination(isolate: *mut c_void);
    fn steer_budget_is_execution_terminating(isolate: *mut c_void) -> bool;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct BudgetDeadline {
    deadline_ms: u64,
    generation: u64,
}

#[derive(Debug, Default)]
struct WatchdogState {
    isolate: usize,
    active: Option<BudgetDeadline>,
    stack: Vec<Option<BudgetDeadline>>,
    next_generation: u64,
    fired_generation: Option<u64>,
    stop: bool,
}

static WATCHDOG: Lazy<Arc<(Mutex<WatchdogState>, Condvar)>> = Lazy::new(|| {
    let shared = Arc::new((Mutex::new(WatchdogState::default()), Condvar::new()));
    let thread_shared = Arc::clone(&shared);
    thread::Builder::new()
        .name("steer-v8-budget".to_string())
        .stack_size(128 * 1024)
        .spawn(move || watchdog_main(thread_shared))
        .expect("failed to start steer V8 budget watchdog");
    shared
});

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

fn napi_error(message: impl Into<String>) -> Error {
    Error::from_reason(message.into())
}

fn capture_current_isolate() -> Result<usize> {
    let isolate = unsafe { steer_budget_current_isolate() };
    if isolate.is_null() {
        return Err(napi_error("V8 isolate is not available on this thread"));
    }
    Ok(isolate as usize)
}

fn install_deadline_for_isolate(isolate: usize, deadline_ms: u64) -> Result<u64> {
    let (lock, condvar) = &**WATCHDOG;
    let mut state = lock
        .lock()
        .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
    if state.isolate != 0 && state.isolate != isolate {
        return Err(napi_error(
            "steer-budget is already attached to another V8 isolate",
        ));
    }
    state.isolate = isolate;
    state.stack.clear();
    state.next_generation = state.next_generation.wrapping_add(1);
    let generation = state.next_generation;
    state.active = Some(BudgetDeadline {
        deadline_ms,
        generation,
    });
    state.fired_generation = None;
    condvar.notify_one();
    Ok(generation)
}

fn push_deadline_for_isolate(isolate: usize, deadline_ms: u64) -> Result<u64> {
    let (lock, condvar) = &**WATCHDOG;
    let mut state = lock
        .lock()
        .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
    if state.isolate != 0 && state.isolate != isolate {
        return Err(napi_error(
            "steer-budget is already attached to another V8 isolate",
        ));
    }
    state.isolate = isolate;
    let previous = state.active;
    let effective_deadline_ms = previous
        .map(|entry| entry.deadline_ms.min(deadline_ms))
        .unwrap_or(deadline_ms);
    state.stack.push(previous);
    state.next_generation = state.next_generation.wrapping_add(1);
    let generation = state.next_generation;
    state.active = Some(BudgetDeadline {
        deadline_ms: effective_deadline_ms,
        generation,
    });
    state.fired_generation = None;
    condvar.notify_one();
    Ok(generation)
}

fn pop_deadline(generation: u64) -> Result<()> {
    let (lock, condvar) = &**WATCHDOG;
    let mut state = lock
        .lock()
        .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
    let restore = state.stack.pop().unwrap_or(None);
    if state.active.map(|entry| entry.generation) == Some(generation)
        || state.active.is_none()
        || state.fired_generation == Some(generation)
    {
        state.active = restore;
    }
    condvar.notify_one();
    Ok(())
}

fn clear_deadline() -> Result<()> {
    let (lock, condvar) = &**WATCHDOG;
    let mut state = lock
        .lock()
        .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
    state.active = None;
    state.stack.clear();
    state.next_generation = state.next_generation.wrapping_add(1);
    state.fired_generation = None;
    condvar.notify_one();
    Ok(())
}

fn did_generation_fire(generation: u64) -> bool {
    let (lock, _) = &**WATCHDOG;
    lock.lock()
        .map(|state| state.fired_generation == Some(generation))
        .unwrap_or(false)
}

fn watchdog_main(shared: Arc<(Mutex<WatchdogState>, Condvar)>) {
    let (lock, condvar) = &*shared;
    let mut state = lock.lock().expect("watchdog mutex poisoned");
    loop {
        while !state.stop && state.active.is_none() {
            state = condvar.wait(state).expect("watchdog mutex poisoned");
        }
        if state.stop {
            return;
        }

        let active = state.active.unwrap();
        let isolate = state.isolate;
        let now = now_ms();

        if active.deadline_ms > now {
            let wait_for = Duration::from_millis(active.deadline_ms - now);
            let (next_state, wait_result) = condvar
                .wait_timeout(state, wait_for)
                .expect("watchdog mutex poisoned");
            state = next_state;
            if !wait_result.timed_out() || state.stop || state.active != Some(active) {
                continue;
            }
        }

        state.active = None;
        state.fired_generation = Some(active.generation);
        drop(state);
        if isolate != 0 {
            unsafe { steer_budget_terminate_execution(isolate as *mut c_void) };
        }
        state = lock.lock().expect("watchdog mutex poisoned");
    }
}

#[napi(js_name = "native_budget_available")]
pub fn native_budget_available() -> bool {
    true
}

#[napi(js_name = "install_script_budget")]
pub fn install_script_budget(deadline_unix_ms: f64) -> Result<()> {
    if !deadline_unix_ms.is_finite() || deadline_unix_ms <= 0.0 {
        return Err(napi_error(
            "deadlineUnixMs must be a positive finite timestamp",
        ));
    }
    let isolate = capture_current_isolate()?;
    let deadline_ms = deadline_unix_ms.ceil().min(u64::MAX as f64) as u64;
    install_deadline_for_isolate(isolate, deadline_ms)?;
    Ok(())
}

#[napi(js_name = "clear_script_budget")]
pub fn clear_script_budget() -> Result<()> {
    clear_deadline()
}

#[napi(js_name = "cancel_termination_flag")]
pub fn cancel_termination_flag() -> Result<bool> {
    let isolate = capture_current_isolate().or_else(|_| {
        let (lock, _) = &**WATCHDOG;
        let state = lock
            .lock()
            .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
        if state.isolate == 0 {
            Err(napi_error("V8 isolate is not available"))
        } else {
            Ok(state.isolate)
        }
    })?;
    let was_terminating = unsafe { steer_budget_is_execution_terminating(isolate as *mut c_void) };
    unsafe { steer_budget_cancel_termination(isolate as *mut c_void) };
    Ok(was_terminating)
}

#[napi(js_name = "is_execution_terminating")]
pub fn is_execution_terminating() -> Result<bool> {
    let isolate = capture_current_isolate().or_else(|_| {
        let (lock, _) = &**WATCHDOG;
        let state = lock
            .lock()
            .map_err(|_| napi_error("script budget watchdog state is unavailable"))?;
        if state.isolate == 0 {
            Err(napi_error("V8 isolate is not available"))
        } else {
            Ok(state.isolate)
        }
    })?;
    Ok(unsafe { steer_budget_is_execution_terminating(isolate as *mut c_void) })
}

#[napi(js_name = "run_function_with_budget")]
pub fn run_function_with_budget(callback: JsFunction, deadline_unix_ms: f64) -> Result<JsUnknown> {
    if !deadline_unix_ms.is_finite() || deadline_unix_ms <= 0.0 {
        return Err(napi_error(
            "deadlineUnixMs must be a positive finite timestamp",
        ));
    }
    let isolate = capture_current_isolate()?;
    let deadline_ms = deadline_unix_ms.ceil().min(u64::MAX as f64) as u64;
    let generation = push_deadline_for_isolate(isolate, deadline_ms)?;
    let result = callback.call_without_args(None);
    let terminating = unsafe { steer_budget_is_execution_terminating(isolate as *mut c_void) };
    let fired = terminating || did_generation_fire(generation);
    if fired {
        unsafe { steer_budget_cancel_termination(isolate as *mut c_void) };
    }
    pop_deadline(generation)?;
    match result {
        Ok(_) if fired => Err(napi_error("Script execution terminated by host deadline")),
        Ok(value) => Ok(value),
        Err(_) if fired => Err(napi_error("Script execution terminated by host deadline")),
        Err(error) => Err(error),
    }
}
