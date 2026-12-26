// Preloaded into a test's child process (see children.ts). Orphaned, it takes the normal SIGTERM path so the
// child's own cleanup still runs, then SIGKILL in case that hangs.

const parentPid = process.ppid;
const timer = setInterval(() => {
  if (process.ppid === parentPid) return;
  clearInterval(timer);
  setTimeout(() => process.kill(process.pid, "SIGKILL"), 2_000);
  process.kill(process.pid, "SIGTERM");
}, 500);
timer.unref();
