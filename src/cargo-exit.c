/*
 * Preloaded (LD_PRELOAD, Linux) into a test binary of libtest by src/cargo-each.mjs and
 * src/cargo-run.sh, to say which test ended the binary: libtest runs each test in a thread named
 * after it (its first 15 bytes, the kernel's), so the thread that calls exit (process::exit) or
 * abort (process::abort, a panic with panic = "abort") is the test's, or one it started (a thread
 * takes its name from the thread that starts it). Its name goes to $PROCTOR_CARGO_EXIT_FILE. The
 * main thread's exit (libtest's own end) says nothing.
 *
 * It takes itself out of the environment at once: LD_PRELOAD as it was ($PROCTOR_CARGO_EXIT_LD, or
 * none), so the processes the tests start do not load it, and the tests see what they would have.
 * Built once (cc -shared -fPIC) and kept beside cargo metadata's copies (src/cargo-meta.mjs).
 */
#define _GNU_SOURCE
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

static char file[4096];

static void tell(void) {
  if (!file[0] || syscall(SYS_gettid) == getpid()) return;
  char name[17] = {0};
  if (prctl(PR_GET_NAME, name, 0, 0, 0) != 0) return;
  int fd = open(file, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  file[0] = 0;
  if (fd < 0) return;
  ssize_t n = write(fd, name, strlen(name));
  (void)n;
  close(fd);
}

/* abort returns to the default and raises it again once this returns */
static void on_abort(int sig) {
  (void)sig;
  tell();
}

__attribute__((constructor)) static void proctor_exit_init(void) {
  const char *f = getenv("PROCTOR_CARGO_EXIT_FILE");
  if (f && strlen(f) < sizeof file) strcpy(file, f);
  const char *was = getenv("PROCTOR_CARGO_EXIT_LD");
  if (was) setenv("LD_PRELOAD", was, 1);
  else unsetenv("LD_PRELOAD");
  unsetenv("PROCTOR_CARGO_EXIT_LD");
  unsetenv("PROCTOR_CARGO_EXIT_FILE");
  if (!file[0]) return;
  atexit(tell);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_abort;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGABRT, &sa, 0);
}
