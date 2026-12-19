/*
 * Preloaded (LD_PRELOAD, Linux) into a test binary of libtest by src/cargo-each.mjs and
 * src/cargo-run.sh, to say which test ended the binary (process::exit, process::abort, a panic with
 * panic = "abort"): libtest runs each test in a thread of its own, started from the main thread in
 * the order of --list less the ignored ones, and named after the test (its first 15 bytes, the
 * kernel's). So each thread the main thread starts is given the next number, a thread started by
 * another takes that one's (a test's own threads are the test's), and the name a thread is first
 * given is kept (a test may name its thread again), for each number too (a thread main started
 * before libtest's are not a test's: src/cargo-each.mjs lines the names up with the tests). When a
 * thread but the main one ends the binary, its number, its first name and its name go to
 * $PROCTOR_CARGO_EXIT_FILE, a line each, then the first name of each number's thread, a line each.
 * The main thread's exit (libtest's own end) says nothing.
 *
 * Through the project's runner it waits for the binary: it acts only in the program named by
 * $PROCTOR_CARGO_EXIT_EXE (where it is set), and leaves the environment to the others (a runner
 * that runs the binary passes it on). Given to cargo itself (src/cargo-each.mjs fast: cargo test
 * with nothing of ours between it and the binaries), it acts in each test binary of the target
 * directory ($PROCTOR_CARGO_EXIT_UNDER/.../deps/<binary>, or .../build/<package>/<hash>/out/<binary>
 * as cargo 1.100 lays a build out), not in cargo, rustc, rustdoc or a build
 * script: there it writes $PROCTOR_CARGO_EXIT_DIR/<binary>.exit, and records the binary's
 * arguments, directory and environment (<binary>.argv, .cwd, .env, as src/cargo-run.sh does), for
 * what is found of a binary that ended early. A binary $PROCTOR_CARGO_EXIT_SKIP names (one the target flags take
 * that is not the batch's: its crate's name, a line each; where a unit's crate has that name too, the
 * name, a tab and the crate's root, which rustc's dep-info beside the binary gives, from
 * $PROCTOR_CARGO_EXIT_WS, the workspace's directory) ends at once, before its main, with nothing to say. With $PROCTOR_CARGO_EXIT_DOC, a doc test's binary (rustdoc's rust_out, which
 * rustdoc does not keep) is kept for coverage: $PROCTOR_CARGO_EXIT_DOC/<its inode, mtime, size>/object, with its
 * directory and environment (cwd, env), once for every process of it. In the binary it takes itself out of the environment
 * at once: LD_PRELOAD as it was ($PROCTOR_CARGO_EXIT_LD, or none), so the processes the tests start
 * do not load it, and the tests see what they would have.
 *
 * With $PROCTOR_CARGO_READS (a directory), the binary also says the files it reads, for coverage's
 * map (src/coverage.ts, readLlvm): each regular file it opens to read (open, open64, openat,
 * openat64, fopen, fopen64; not to write, create or truncate), its real path (the kernel's, of the
 * file it opened), once, a line each, in $PROCTOR_CARGO_READS/reads-<pid>.txt after a first line
 * with the binary's own path. Not its children's (they do not load it), nor what the C library
 * opens for itself.
 * Built once (cc -shared -fPIC) and kept beside cargo metadata's copies (src/cargo-meta.mjs).
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static char file[4096];
static int next;
static __thread int mine = -1;
static __thread int own;
static __thread char first[16];
/* each number's first name (the threads main started): chunks of CHUNK names, each made when a
   number first needs it (CHUNKS of them: 2^28 threads) */
#define CHUNK 4096
#define CHUNKS 65536
static char (*chunks[CHUNKS])[16];

/* the place of a number's name, made if it is not there (0: past them all, or no memory) */
static char *name_at(int n, int make) {
  if (n < 0 || n / CHUNK >= CHUNKS) return 0;
  char(*c)[16] = __atomic_load_n(&chunks[n / CHUNK], __ATOMIC_ACQUIRE);
  if (!c && make) {
    char(*fresh)[16] = calloc(CHUNK, 16);
    if (!fresh) return 0;
    char(*none)[16] = 0;
    if (__atomic_compare_exchange_n(&chunks[n / CHUNK], &none, fresh, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) c = fresh;
    else {
      free(fresh);
      c = none;
    }
  }
  return c ? c[n % CHUNK] : 0;
}

typedef int (*create_fn)(pthread_t *, const pthread_attr_t *, void *(*)(void *), void *);
typedef int (*setname_fn)(pthread_t, const char *);

struct start {
  void *(*run)(void *);
  void *arg;
  int number;
  int own;
};

static void *started(void *p) {
  struct start s = *(struct start *)p;
  free(p);
  mine = s.number;
  own = s.own;
  return s.run(s.arg);
}

int pthread_create(pthread_t *t, const pthread_attr_t *a, void *(*run)(void *), void *arg) {
  static create_fn real;
  if (!real) real = (create_fn)dlsym(RTLD_NEXT, "pthread_create");
  struct start *s = file[0] ? malloc(sizeof *s) : 0;
  if (!s) return real(t, a, run, arg);
  s->run = run;
  s->arg = arg;
  s->own = syscall(SYS_gettid) == getpid();
  s->number = s->own ? __atomic_fetch_add(&next, 1, __ATOMIC_SEQ_CST) : mine;
  int r = real(t, a, started, s);
  if (r != 0) free(s);
  return r;
}

int pthread_setname_np(pthread_t t, const char *name) {
  static setname_fn real;
  if (!real) real = (setname_fn)dlsym(RTLD_NEXT, "pthread_setname_np");
  if (file[0] && !first[0] && pthread_equal(t, pthread_self())) {
    strncpy(first, name, sizeof first - 1);
    char *at = own ? name_at(mine, 1) : 0;
    if (at) strncpy(at, name, 15);
  }
  return real ? real(t, name) : 0;
}

static void put(int fd, const char *s) {
  ssize_t n = write(fd, s, strlen(s));
  (void)n;
}

/* ---- the files the binary reads ($PROCTOR_CARGO_READS) ---- */

static int reads = -1;
/* the paths said, by their hash (FNV-1a; 0: free): one is said again only when the table is full there */
#define SEEN 16384
static unsigned long long seen[SEEN];

static int said_before(const char *s, size_t n) {
  unsigned long long h = 1469598103934665603ULL;
  for (size_t i = 0; i < n; i++) h = (h ^ (unsigned char)s[i]) * 1099511628211ULL;
  if (!h) h = 1;
  for (unsigned i = 0; i < 64; i++) {
    unsigned long long *slot = &seen[(h + i) % SEEN];
    unsigned long long was = __atomic_load_n(slot, __ATOMIC_ACQUIRE);
    if (was == h) return 1;
    if (was) continue;
    if (__atomic_compare_exchange_n(slot, &was, h, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) return 0;
    if (was == h) return 1;
  }
  return 0;
}

/* the file of fd, opened with flags, said when it is a regular file opened to read */
static void opened(int fd, int flags) {
  if (reads < 0 || fd < 0 || (flags & O_ACCMODE) == O_WRONLY || (flags & (O_CREAT | O_TRUNC))) return;
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) return;
  char link[32], path[PATH_MAX + 1];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  ssize_t n = readlink(link, path, PATH_MAX - 1);
  if (n <= 0 || path[0] != '/') return;
  path[n++] = '\n';
  if (said_before(path, (size_t)n)) return;
  ssize_t w = write(reads, path, (size_t)n);
  (void)w;
}

/* fopen's mode as open's flags (as much as opened looks at) */
static int mode_flags(const char *mode) {
  if (!mode) return O_WRONLY;
  int plus = strchr(mode, '+') != 0;
  if (mode[0] == 'r') return plus ? O_RDWR : O_RDONLY;
  return (plus ? O_RDWR : O_WRONLY) | O_CREAT;
}

typedef int (*open_fn)(const char *, int, ...);
typedef int (*openat_fn)(int, const char *, int, ...);
typedef FILE *(*fopen_fn)(const char *, const char *);

/* open's mode, when its flags say there is one */
#define MODE(flags, last)                                  \
  mode_t mode = 0;                                         \
  if ((flags) & (O_CREAT | O_TMPFILE)) {                   \
    va_list ap;                                            \
    va_start(ap, last);                                    \
    mode = (mode_t)va_arg(ap, int);                        \
    va_end(ap);                                            \
  }

int open(const char *path, int flags, ...) {
  static open_fn real;
  if (!real) real = (open_fn)dlsym(RTLD_NEXT, "open");
  MODE(flags, flags);
  int fd = real(path, flags, mode);
  opened(fd, flags);
  return fd;
}

int open64(const char *path, int flags, ...) {
  static open_fn real;
  if (!real) real = (open_fn)dlsym(RTLD_NEXT, "open64");
  MODE(flags, flags);
  int fd = real(path, flags, mode);
  opened(fd, flags);
  return fd;
}

int openat(int dir, const char *path, int flags, ...) {
  static openat_fn real;
  if (!real) real = (openat_fn)dlsym(RTLD_NEXT, "openat");
  MODE(flags, flags);
  int fd = real(dir, path, flags, mode);
  opened(fd, flags);
  return fd;
}

int openat64(int dir, const char *path, int flags, ...) {
  static openat_fn real;
  if (!real) real = (openat_fn)dlsym(RTLD_NEXT, "openat64");
  MODE(flags, flags);
  int fd = real(dir, path, flags, mode);
  opened(fd, flags);
  return fd;
}

FILE *fopen(const char *path, const char *m) {
  static fopen_fn real;
  if (!real) real = (fopen_fn)dlsym(RTLD_NEXT, "fopen");
  FILE *f = real(path, m);
  if (f) opened(fileno(f), mode_flags(m));
  return f;
}

FILE *fopen64(const char *path, const char *m) {
  static fopen_fn real;
  if (!real) real = (fopen_fn)dlsym(RTLD_NEXT, "fopen64");
  FILE *f = real(path, m);
  if (f) opened(fileno(f), mode_flags(m));
  return f;
}

/* the binary's reads into dir/reads-<pid>.txt, after its own path */
static void start_reads(const char *dir) {
  char f[PATH_MAX], self[PATH_MAX + 1];
  if ((size_t)snprintf(f, sizeof f, "%s/reads-%d.txt", dir, (int)getpid()) >= sizeof f) return;
  ssize_t n = readlink("/proc/self/exe", self, PATH_MAX - 1);
  if (n <= 0) return;
  self[n++] = '\n';
  static open_fn real;
  if (!real) real = (open_fn)dlsym(RTLD_NEXT, "open");
  int fd = real ? real(f, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644) : -1;
  if (fd < 0) return;
  ssize_t w = write(fd, self, (size_t)n);
  (void)w;
  reads = fd;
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
  int n0 = __atomic_load_n(&next, __ATOMIC_SEQ_CST);
  for (int k = 0; k < n0; k++) {
    const char *at = name_at(k, 0);
    put(fd, "\n");
    if (at) put(fd, at);
  }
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

/* a test binary of the build directory (its name, else 0): under/.../deps/<name>, or, as cargo lays
   a build out since 1.100, under/.../build/<package>/<hash>/out/<name>-<hash> (there the binary of a
   [[bin]] that is not a test is out/<name>, and a build script's out/build_script_build) */
static const char *test_binary(const char *under, char *self, size_t n) {
  char root[PATH_MAX];
  ssize_t k = readlink("/proc/self/exe", self, n - 1);
  if (k <= 0 || !realpath(under, root)) return 0;
  self[k] = 0;
  size_t r = strlen(root);
  char *name = strrchr(self, '/');
  if (strncmp(self, root, r) != 0 || self[r] != '/' || !name) return 0;
  if (name - self >= 5 && strncmp(name - 5, "/deps", 5) == 0) return name + 1;
  const char *top = self + r, *out = name - 4;
  if (out <= top || strncmp(out, "/out", 4) != 0) return 0;
  const char *hash = out - 1;
  while (hash > top && *hash != '/') hash--;
  const char *pkg = hash - 1;
  while (pkg > top && *pkg != '/') pkg--;
  size_t h = (size_t)(out - hash - 1);
  const char *dash = strrchr(name + 1, '-');
  if (h == 0 || pkg - top < 6 || strncmp(pkg - 6, "/build", 6) != 0 || hash - pkg < 2 || !dash || strlen(dash + 1) != h || strncmp(dash + 1, hash + 1, h) != 0) return 0;
  return name + 1;
}

/* the crate's root of the binary self: the first source of rustc's dep-info beside it (self.d), from
   the workspace's directory (ws) where it is not absolute, real; 0 when it cannot be read */
static int root_of(const char *self, const char *ws, char *out) {
  char f[PATH_MAX + 4], head[PATH_MAX * 2], src[PATH_MAX];
  snprintf(f, sizeof f, "%s.d", self);
  int fd = open(f, O_RDONLY);
  if (fd < 0) return 0;
  ssize_t n = read(fd, head, sizeof head - 1);
  close(fd);
  if (n <= 0) return 0;
  head[n] = 0;
  /* target: first ... (a space in a path is "\ ", the target's colon is the first unescaped ": ") */
  char *p = head;
  while (*p && *p != '\n' && !(p[0] == ':' && p[1] == ' ' && (p == head || p[-1] != '\\'))) p++;
  if (p[0] != ':') return 0;
  p += 2;
  size_t k = 0;
  if (*p != '/') {
    if (!ws || strlen(ws) + 1 >= sizeof src) return 0;
    k = strlen(ws);
    memcpy(src, ws, k);
    src[k++] = '/';
  }
  for (; *p && *p != '\n' && k < sizeof src - 1; p++) {
    if (p[0] == '\\' && p[1] == ' ') src[k++] = *++p;
    else if (*p == ' ') break;
    else src[k++] = *p;
  }
  src[k] = 0;
  return realpath(src, out) != 0;
}

/* whether the binary is one of those named: its crate (its file's name less cargo's -<16 hex
   digits>), a line each, or a crate's name, a tab and its root (real), for one of two crates that
   share a name: then by its root (root_of) */
static int skipped(const char *self, const char *bin, const char *list, const char *ws) {
  size_t n = strlen(bin);
  if (n > 17 && bin[n - 17] == '-' && strspn(bin + n - 16, "0123456789abcdef") == 16) n -= 17;
  char root[PATH_MAX];
  int known = -1;
  for (const char *l = list; *l;) {
    const char *e = strchr(l, '\n');
    size_t k = e ? (size_t)(e - l) : strlen(l);
    const char *tab = memchr(l, '\t', k);
    size_t c = tab ? (size_t)(tab - l) : k;
    if (c == n && strncmp(l, bin, n) == 0) {
      if (!tab) return 1;
      if (known < 0) known = root_of(self, ws, root);
      size_t r = k - c - 1;
      if (known && strlen(root) == r && strncmp(root, tab + 1, r) == 0) return 1;
    }
    if (!e) break;
    l = e + 1;
  }
  return 0;
}

/*
 * a doc test's binary, kept once (by its inode, mtime and size) with its directory and environment:
 * DOC/<dev>-<inode>-<mtime>-<size>/{object,cwd,env}. Not by the inode alone: rustdoc deletes each
 * binary when it ends, and the file system gives its inode to the next one it builds, which then
 * read as kept (§72: the lines of one doc test missing under load).
 */
static void keep_doc(const char *doc) {
  struct stat st;
  char d[PATH_MAX], f[PATH_MAX + 16], buf[65536];
  if (stat("/proc/self/exe", &st) != 0) return;
  snprintf(d, sizeof d, "%s/%lu-%lu-%lld.%09ld-%lld", doc, (unsigned long)st.st_dev, (unsigned long)st.st_ino, (long long)st.st_mtim.tv_sec, (long)st.st_mtim.tv_nsec, (long long)st.st_size);
  if (mkdir(d, 0755) != 0) return;
  int in = open("/proc/self/exe", O_RDONLY), out;
  snprintf(f, sizeof f, "%s/object.tmp", d);
  if (in >= 0 && (out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0755)) >= 0) {
    ssize_t n;
    while ((n = read(in, buf, sizeof buf)) > 0)
      if (write(out, buf, n) != n) break;
    close(out);
    char g[PATH_MAX + 16];
    snprintf(g, sizeof g, "%s/object", d);
    rename(f, g);
  }
  if (in >= 0) close(in);
  snprintf(f, sizeof f, "%s/cwd", d);
  if (getcwd(buf, sizeof buf) && (out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0644)) >= 0) {
    put(out, buf);
    put(out, "\n");
    close(out);
  }
  snprintf(f, sizeof f, "%s/env", d);
  if ((out = open(f, O_WRONLY | O_CREAT | O_TRUNC, 0644)) >= 0) {
    extern char **environ;
    for (char **e = environ; *e; e++) {
      ssize_t w = write(out, *e, strlen(*e) + 1);
      (void)w;
    }
    close(out);
  }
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
  const char *doc = getenv("PROCTOR_CARGO_EXIT_DOC");
  char self[PATH_MAX], base[PATH_MAX];
  const char *name = 0;
  base[0] = 0;
  if (exe) {
    if (!is_it(exe)) return;
  } else if (dir && under) {
    if (!(name = test_binary(under, self, sizeof self))) {
      /* rustdoc's binary of doc tests (a merged one runs once for each of them) */
      ssize_t k = readlink("/proc/self/exe", self, sizeof self - 1);
      if (doc && k > 0) {
        self[k] = 0;
        const char *b = strrchr(self, '/');
        if (b && strncmp(b + 1, "rust_out", 8) == 0 && (b[9] == 0 || strcmp(b + 9, ".exe") == 0)) keep_doc(doc);
      }
      return;
    }
    const char *skip = getenv("PROCTOR_CARGO_EXIT_SKIP");
    if (skip && skipped(self, name, skip, getenv("PROCTOR_CARGO_EXIT_WS"))) _exit(0);
    snprintf(base, sizeof base, "%s/%s", dir, name);
  }
  const char *rd = getenv("PROCTOR_CARGO_READS");
  if (rd) start_reads(rd);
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
  unsetenv("PROCTOR_CARGO_EXIT_SKIP");
  unsetenv("PROCTOR_CARGO_EXIT_WS");
  unsetenv("PROCTOR_CARGO_EXIT_DOC");
  unsetenv("PROCTOR_CARGO_READS");
  if (base[0]) record(base);
  if (!file[0]) return;
  atexit(tell);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_abort;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGABRT, &sa, 0);
}
