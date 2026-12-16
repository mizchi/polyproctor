/*
 * Preloaded (LD_PRELOAD, Linux) into a test binary of libtest by src/cargo-each.mjs and
 * src/cargo-run.sh, to say which test ended the binary (process::exit, process::abort, a panic with
 * panic = "abort"): libtest runs each test in a thread of its own, started from the main thread in
 * the order of --list less the ignored ones, and named after the test (its first 15 bytes, the
 * kernel's). So each thread the main thread starts is given the next number, a thread started by
 * another takes that one's (a test's own threads are the test's), and the name a thread is first
 * given is kept (a test may name its thread again). When a thread but the main one ends the binary,
 * its number, its first name and its name go to $PROCTOR_CARGO_EXIT_FILE, a line each. The main
 * thread's exit (libtest's own end) says nothing.
 *
 * Through the project's runner it waits for the binary: it acts only in the program named by
 * $PROCTOR_CARGO_EXIT_EXE (where it is set), and leaves the environment to the others (a runner
 * that runs the binary passes it on). Given to cargo itself (src/cargo-each.mjs fast: cargo test
 * with nothing of ours between it and the binaries), it acts in each test binary of the target
 * directory ($PROCTOR_CARGO_EXIT_UNDER/.../deps/<binary>), not in cargo, rustc, rustdoc or a build
 * script: there it writes $PROCTOR_CARGO_EXIT_DIR/<binary>.exit, and records the binary's
 * arguments, directory and environment (<binary>.argv, .cwd, .env, as src/cargo-run.sh does), for
 * what is found of a binary that ended early. In the binary it takes itself out of the environment
 * at once: LD_PRELOAD as it was ($PROCTOR_CARGO_EXIT_LD, or none), so the processes the tests start
 * do not load it, and the tests see what they would have.
 * Built once (cc -shared -fPIC) and kept beside cargo metadata's copies (src/cargo-meta.mjs).
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

static char file[4096];
static int next;
static __thread int mine = -1;
static __thread char first[16];

typedef int (*create_fn)(pthread_t *, const pthread_attr_t *, void *(*)(void *), void *);
typedef int (*setname_fn)(pthread_t, const char *);

struct start {
  void *(*run)(void *);
  void *arg;
  int number;
};

static void *started(void *p) {
  struct start s = *(struct start *)p;
  free(p);
  mine = s.number;
  return s.run(s.arg);
}

int pthread_create(pthread_t *t, const pthread_attr_t *a, void *(*run)(void *), void *arg) {
  static create_fn real;
  if (!real) real = (create_fn)dlsym(RTLD_NEXT, "pthread_create");
  struct start *s = file[0] ? malloc(sizeof *s) : 0;
  if (!s) return real(t, a, run, arg);
  s->run = run;
  s->arg = arg;
  s->number = syscall(SYS_gettid) == getpid() ? __atomic_fetch_add(&next, 1, __ATOMIC_SEQ_CST) : mine;
  int r = real(t, a, started, s);
  if (r != 0) free(s);
  return r;
}

int pthread_setname_np(pthread_t t, const char *name) {
  static setname_fn real;
  if (!real) real = (setname_fn)dlsym(RTLD_NEXT, "pthread_setname_np");
  if (file[0] && !first[0] && pthread_equal(t, pthread_self())) strncpy(first, name, sizeof first - 1);
  return real ? real(t, name) : 0;
}

static void put(int fd, const char *s) {
  ssize_t n = write(fd, s, strlen(s));
  (void)n;
}

static void tell(void) {
  if (!file[0] || syscall(SYS_gettid) == getpid()) return;
  char name[17] = {0};
  if (prctl(PR_GET_NAME, name, 0, 0, 0) != 0) name[0] = 0;
  int fd = open(file, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  file[0] = 0;
  if (fd < 0) return;
  /* its number (-1: none, a thread started before the binary's main thread was known) */
  char num[16];
  int i = sizeof num - 1;
  unsigned n = mine < 0 ? 1 : (unsigned)mine;
  num[i] = 0;
  do num[--i] = (char)('0' + n % 10), n /= 10;
  while (n);
  if (mine < 0) num[--i] = '-';
  put(fd, num + i);
  put(fd, "\n");
  put(fd, first);
  put(fd, "\n");
  put(fd, name);
  close(fd);
}

/* abort returns to the default and raises it again once this returns */
static void on_abort(int sig) {
  (void)sig;
  tell();
}

/* whether this program is the one named (the binary, not a runner on the way to it) */
static int is_it(const char *exe) {
  char a[PATH_MAX], b[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", a, sizeof a - 1);
  if (n <= 0 || !realpath(exe, b)) return 0;
  a[n] = 0;
  return strcmp(a, b) == 0;
}

/* a test binary of the target directory: under/.../deps/<name> (its name, else 0) */
static const char *test_binary(const char *under, char *self, size_t n) {
  char root[PATH_MAX];
  ssize_t k = readlink("/proc/self/exe", self, n - 1);
  if (k <= 0 || !realpath(under, root)) return 0;
  self[k] = 0;
  size_t r = strlen(root);
  char *name = strrchr(self, '/');
  if (strncmp(self, root, r) != 0 || self[r] != '/' || !name || name - self < 5 || strncmp(name - 5, "/deps", 5) != 0) return 0;
  return name + 1;
}

/* what src/cargo-run.sh records of a binary: <base>.argv (NUL after each), .cwd, .env (NUL after each) */
static void record(const char *base) {
  char f[PATH_MAX + 8], buf[8192];
  int out, in = open("/proc/self/cmdline", O_RDONLY);
  snprintf(f, sizeof f, "%s.argv", base);
  if (in >= 0 && (out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0644)) >= 0) {
    ssize_t n;
    while ((n = read(in, buf, sizeof buf)) > 0) {
      ssize_t w = write(out, buf, n);
      (void)w;
    }
    close(out);
  }
  if (in >= 0) close(in);
  snprintf(f, sizeof f, "%s.cwd", base);
  if (getcwd(buf, sizeof buf) && (out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0644)) >= 0) {
    put(out, buf);
    put(out, "\n");
    close(out);
  }
  snprintf(f, sizeof f, "%s.env", base);
  if ((out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0644)) >= 0) {
    extern char **environ;
    for (char **e = environ; *e; e++) {
      ssize_t w = write(out, *e, strlen(*e) + 1);
      (void)w;
    }
    close(out);
  }
}

__attribute__((constructor)) static void proctor_exit_init(void) {
  const char *exe = getenv("PROCTOR_CARGO_EXIT_EXE");
  const char *dir = getenv("PROCTOR_CARGO_EXIT_DIR");
  const char *under = getenv("PROCTOR_CARGO_EXIT_UNDER");
  char self[PATH_MAX], base[PATH_MAX];
  const char *name = 0;
  base[0] = 0;
  if (exe) {
    if (!is_it(exe)) return;
  } else if (dir && under) {
    if (!(name = test_binary(under, self, sizeof self))) return;
    snprintf(base, sizeof base, "%s/%s", dir, name);
  }
  const char *f = getenv("PROCTOR_CARGO_EXIT_FILE");
  if (f && strlen(f) < sizeof file) strcpy(file, f);
  else if (base[0] && strlen(base) + 5 < sizeof file) snprintf(file, sizeof file, "%s.exit", base);
  const char *was = getenv("PROCTOR_CARGO_EXIT_LD");
  if (was) setenv("LD_PRELOAD", was, 1);
  else unsetenv("LD_PRELOAD");
  unsetenv("PROCTOR_CARGO_EXIT_LD");
  unsetenv("PROCTOR_CARGO_EXIT_FILE");
  unsetenv("PROCTOR_CARGO_EXIT_EXE");
  unsetenv("PROCTOR_CARGO_EXIT_DIR");
  unsetenv("PROCTOR_CARGO_EXIT_UNDER");
  if (base[0]) record(base);
  if (!file[0]) return;
  atexit(tell);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_abort;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGABRT, &sa, 0);
}
