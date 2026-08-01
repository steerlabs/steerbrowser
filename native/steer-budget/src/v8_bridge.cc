#include <v8.h>

extern "C" void* steer_budget_current_isolate() {
  return v8::Isolate::GetCurrent();
}

extern "C" void steer_budget_terminate_execution(void* isolate) {
  if (isolate == nullptr) return;
  static_cast<v8::Isolate*>(isolate)->TerminateExecution();
}

extern "C" void steer_budget_cancel_termination(void* isolate) {
  if (isolate == nullptr) return;
  static_cast<v8::Isolate*>(isolate)->CancelTerminateExecution();
}

extern "C" bool steer_budget_is_execution_terminating(void* isolate) {
  if (isolate == nullptr) return false;
  return static_cast<v8::Isolate*>(isolate)->IsExecutionTerminating();
}
