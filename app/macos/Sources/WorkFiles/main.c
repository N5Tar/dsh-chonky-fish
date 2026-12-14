// One invocation handles one project operation. Names originate in untrusted model output.
// Only the native component walk and the final, descriptor-relative operation touch the project.
#include <copyfile.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

enum { OK = 0, DENIED = 1, MISSING = 2 };

typedef struct {
    const char *root;
    uintmax_t device, inode;
    size_t max_bytes, max_entries;
    char directory[PATH_MAX];
    const char *name;
} Target;

static bool decimal(const char *text, uintmax_t *value) {
    if (!*text || text[strspn(text, "0123456789")]) return false;
    errno = 0;
    *value = strtoumax(text, NULL, 10);
    return !errno;
}

static bool component(const char *name) {
    if (!*name || *name == '.' || strlen(name) > NAME_MAX) return false;
    for (const unsigned char *c = (const unsigned char *)name; *c; ++c)
        if (*c < 0x20 || *c == 0x7f || *c == '/' || *c == '\\' || *c == ':') return false;
    return true;
}

static bool identify(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}

static bool regular(const Target *t, const struct stat *st) {
    return S_ISREG(st->st_mode) && st->st_nlink == 1 && (uintmax_t)st->st_dev == t->device &&
        !(st->st_mode & (S_IXUSR | S_IXGRP | S_IXOTH | S_ISUID | S_ISGID | S_ISVTX)) &&
        !(st->st_flags & UF_HIDDEN) && st->st_size >= 0 && (uintmax_t)st->st_size <= t->max_bytes;
}

static int walk(const Target *t) {
    const int flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY;
    int dir = open(t->root, flags);
    struct stat st;
    if (dir < 0) return -1;
    if (fstat(dir, &st) != 0 || (uintmax_t)st.st_dev != t->device || st.st_ino != t->inode) goto reject;
    if (!*t->directory) return dir;
    char copy[PATH_MAX];
    strlcpy(copy, t->directory, sizeof(copy));
    char *path = copy, *part;
    while ((part = strsep(&path, "/")) != NULL) {
        if (!component(part)) goto reject;
        int child = openat(dir, part, flags);
        if (child < 0) goto reject;
        close(dir);
        dir = child;
        if (fstat(dir, &st) || (uintmax_t)st.st_dev != t->device || (st.st_flags & UF_HIDDEN)) goto reject;
    }
    return dir;
reject:
    close(dir);
    return -1;
}

static bool same_directory(const Target *t, int dir) {
    int current = walk(t);
    if (current < 0) return false;
    struct stat a, b;
    bool valid = !fstat(dir, &a) && !fstat(current, &b) && identify(&a, &b);
    close(current);
    return valid;
}

static bool same_name(int dir, const char *name, const struct stat *expected) {
    struct stat actual;
    return !fstatat(dir, name, &actual, AT_SYMLINK_NOFOLLOW) && identify(&actual, expected);
}

static int list(const Target *t, int dir) {
    DIR *stream = fdopendir(dir);
    if (!stream) return DENIED;
    size_t count = 0;
    putchar('[');
    while (count < t->max_entries) {
        errno = 0;
        struct dirent *entry = readdir(stream);
        if (!entry) {
            if (errno) return DENIED;
            break;
        }
        const char *name = entry->d_name;
        struct stat st;
        if (!component(name) || fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) ||
            (uintmax_t)st.st_dev != t->device || (st.st_flags & UF_HIDDEN) ||
            (!S_ISDIR(st.st_mode) && !regular(t, &st))) continue;
        if (count++) putchar(',');
        putchar('"');
        for (const unsigned char *c = (const unsigned char *)name; *c; ++c) {
            if (*c == '"') putchar('\\');
            putchar(*c);
        }
        if (S_ISDIR(st.st_mode)) putchar('/');
        putchar('"');
    }
    if (!same_directory(t, dir)) return DENIED;
    closedir(stream);
    putchar(']');
    return fflush(stdout) || ferror(stdout) ? DENIED : OK;
}

static bool same_permissions(const struct stat *a, const struct stat *b) {
    return a->st_mode == b->st_mode && a->st_uid == b->st_uid && a->st_gid == b->st_gid && a->st_flags == b->st_flags;
}

static bool unchanged(const Target *t, int file, const struct stat *before) {
    struct stat after;
    return !fstat(file, &after) && identify(&after, before) && regular(t, &after) &&
        after.st_size == before->st_size && same_permissions(&after, before) &&
        after.st_mtimespec.tv_sec == before->st_mtimespec.tv_sec &&
        after.st_mtimespec.tv_nsec == before->st_mtimespec.tv_nsec &&
        after.st_ctimespec.tv_sec == before->st_ctimespec.tv_sec &&
        after.st_ctimespec.tv_nsec == before->st_ctimespec.tv_nsec;
}

// Compare the ordered binary ACLs, including deny entries and inheritance flags. ENOENT
// is how Darwin represents an absent extended ACL. Other errors cannot establish equality.
static bool no_acl(int fd) {
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (!acl) return errno == ENOENT;
    acl_free(acl);
    return false;
}

static bool check_acl(int source, int copy) {
    acl_t acl = acl_get_fd_np(source, ACL_TYPE_EXTENDED);
    if (!acl) return errno == ENOENT && (copy < 0 || no_acl(copy));
    bool ok = false;
    acl_t other = NULL;
    if (acl_valid(acl)) goto done;
    acl_entry_t entry;
    for (int i = ACL_FIRST_ENTRY; !acl_get_entry(acl, i, &entry); i = ACL_NEXT_ENTRY) {
        acl_tag_t tag;
        acl_permset_mask_t rights;
        if (acl_get_tag_type(entry, &tag) || acl_get_permset_mask_np(entry, &rights)) goto done;
        if (tag == ACL_EXTENDED_ALLOW && (rights & (ACL_EXECUTE | ACL_CHANGE_OWNER | ACL_WRITE_SECURITY))) goto done;
        if (tag == ACL_EXTENDED_DENY && (rights & ACL_DELETE)) goto done;
    }
    if (copy < 0) { ok = true; goto done; }
    other = acl_get_fd_np(copy, ACL_TYPE_EXTENDED);
    ssize_t size = acl_size(acl);
    if (!other || size <= 0 || size != acl_size(other)) goto done;
    void *a = calloc(1, (size_t)size), *b = calloc(1, (size_t)size);
    ok = a && b && acl_copy_ext(a, acl, size) == size && acl_copy_ext(b, other, size) == size &&
        !memcmp(a, b, (size_t)size);
    free(a);
    free(b);
done:
    if (other) acl_free(other);
    acl_free(acl);
    return ok;
}

// Check bounds before fcopyfile. It may skip an attribute without returning an error,
// so also verify every name and byte on the staged file before publishing it.
static bool check_attributes(const Target *t, int source, int copy) {
    ssize_t count = flistxattr(source, NULL, 0, XATTR_SHOWCOMPRESSION);
    if (count < 0 || (size_t)count > t->max_bytes ||
        (copy >= 0 && flistxattr(copy, NULL, 0, XATTR_SHOWCOMPRESSION) != count)) return false;
    if (!count) return true;
    char *names = malloc((size_t)count);
    bool ok = false;
    if (!names || flistxattr(source, names, (size_t)count, XATTR_SHOWCOMPRESSION) != count) goto done;
    size_t remaining = t->max_bytes - (size_t)count;
    for (const char *name = names; name < names + count; name += strlen(name) + 1) {
        // A text edit cannot safely reproduce alternate data streams, compression or signatures.
        if (!strcmp(name, XATTR_RESOURCEFORK_NAME) || !strcmp(name, "com.apple.decmpfs") ||
            !strncmp(name, "com.apple.cs.", strlen("com.apple.cs."))) goto done;
        ssize_t length = fgetxattr(source, name, NULL, 0, 0, 0);
        if (length < 0 || (size_t)length > remaining) goto done;
        remaining -= (size_t)length;
        if (copy < 0) continue;
        size_t size = (size_t)length + 1;
        void *a = malloc(size), *b = malloc(size);
        bool same = a && b && fgetxattr(source, name, a, size, 0, 0) == length &&
            fgetxattr(copy, name, b, size, 0, 0) == length && !memcmp(a, b, (size_t)length);
        free(a);
        free(b);
        if (!same) goto done;
    }
    ok = true;
done:
    free(names);
    return ok;
}

static bool preserve_metadata(const Target *t, int file, int stage, const struct stat *before, const struct stat *staged) {
    if (before->st_uid != geteuid() || before->st_flags || !check_acl(file, -1) || !check_attributes(t, file, -1)) return false;
    if (before->st_gid != staged->st_gid && fchown(stage, (uid_t)-1, before->st_gid)) return false;
    // Never copy data, timestamps, file flags or privilege bits. Apply the mode only
    // after the source ACL has been restored to the private staging file.
    return !fcopyfile(file, stage, NULL, COPYFILE_ACL | COPYFILE_XATTR) && check_acl(file, stage) &&
        check_attributes(t, file, stage) && !fchmod(stage, before->st_mode & 0666) && !fsync(stage);
}

static bool read_all(int file, unsigned char *bytes, size_t length) {
    size_t offset = 0;
    while (offset < length) {
        ssize_t n = pread(file, bytes + offset, length - offset, (off_t)offset);
        if (n <= 0) return false;
        offset += (size_t)n;
    }
    return true;
}

static bool write_all(int file, const unsigned char *bytes, size_t length) {
    while (length) {
        ssize_t n = write(file, bytes, length);
        if (n <= 0) return false;
        bytes += n;
        length -= (size_t)n;
    }
    return fsync(file) == 0;
}

// Never truncate a file supplied by the project. Stage a new inode, then use an exclusive
// create or a swap that retains the displaced entry until its identity has been checked.
static int publish(const Target *t, int dir, int file, const struct stat *before, unsigned char *bytes) {
    char header[32];
    uintmax_t expected_size;
    if (!fgets(header, sizeof(header), stdin)) return DENIED;
    char *newline = strchr(header, '\n');
    if (!newline) return DENIED;
    *newline = '\0';
    if (!decimal(header, &expected_size) || expected_size != (uintmax_t)before->st_size) return DENIED;
    size_t length = (size_t)expected_size;
    unsigned char *expected = malloc(length + 1);
    unsigned char *updated = malloc(t->max_bytes + 1);
    if (!expected || !updated || fread(expected, 1, length, stdin) != length) return DENIED;
    size_t size = fread(updated, 1, t->max_bytes + 1, stdin);
    if (size > t->max_bytes || !feof(stdin) || ferror(stdin) || !same_directory(t, dir)) return DENIED;
    if (file >= 0 && (!read_all(file, bytes, length) || memcmp(bytes, expected, length) ||
                      !unchanged(t, file, before) || !same_name(dir, t->name, before))) return DENIED;

    char temporary[64];
    snprintf(temporary, sizeof(temporary), ".chonkyfish-%08x%08x%08x%08x", arc4random(), arc4random(), arc4random(), arc4random());
    int stage = openat(dir, temporary, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    struct stat staged;
    if (stage < 0 || fstat(stage, &staged)) return DENIED;
    if (staged.st_uid != geteuid() || !no_acl(stage) || !write_all(stage, updated, size) ||
        (file >= 0 && !preserve_metadata(t, file, stage, before, &staged)) ||
        fstat(stage, &staged) || !regular(t, &staged) || staged.st_size != (off_t)size ||
        !read_all(stage, bytes, size) || memcmp(bytes, updated, size) ||
        !same_directory(t, dir) || !same_name(dir, temporary, &staged)) goto reject;
    if (file >= 0 && (!same_permissions(before, &staged) || !check_acl(file, stage) ||
                      !read_all(file, bytes, length) || memcmp(bytes, expected, length) ||
                      !unchanged(t, file, before) || !same_name(dir, t->name, before))) goto reject;
    if (!unchanged(t, stage, &staged)) goto reject;

    unsigned int action = file < 0 ? RENAME_EXCL : RENAME_SWAP;
    if (renameatx_np(dir, temporary, dir, t->name, action | RENAME_NOFOLLOW_ANY)) goto reject;
    if (!same_name(dir, t->name, &staged)) return DENIED;
    // A non-cooperating writer can ignore flock. Recheck the displaced file before discarding it.
    struct stat displaced, published;
    bool altered = fstat(stage, &published) || !regular(t, &published) || !same_permissions(&staged, &published) ||
        published.st_size != (off_t)size || !read_all(stage, bytes, size) || memcmp(bytes, updated, size);
    bool changed = file >= 0 && (!same_name(dir, temporary, before) || fstat(file, &displaced) ||
        !regular(t, &displaced) || displaced.st_size != before->st_size ||
        !same_permissions(before, &displaced) || !check_acl(file, stage) || !check_attributes(t, file, stage) ||
        !read_all(file, bytes, length) || memcmp(bytes, expected, length));
    if (!same_directory(t, dir) || altered || changed) {
        if (!same_name(dir, t->name, &staged)) return DENIED;
        if (file >= 0 && renameatx_np(dir, temporary, dir, t->name, RENAME_SWAP | RENAME_NOFOLLOW_ANY) == 0) goto reject;
        if (file < 0) unlinkat(dir, t->name, 0);
        return DENIED;
    }
    if (file >= 0 && (!same_name(dir, temporary, before) || unlinkat(dir, temporary, 0))) return DENIED;
    return OK;
reject:
    if (same_name(dir, temporary, &staged)) unlinkat(dir, temporary, 0);
    return DENIED;
}

int main(int argc, char **argv) {
    if (argc != 8) return DENIED;
    const bool listing = !strcmp(argv[1], "list"), reading = !strcmp(argv[1], "read"), creating = !strcmp(argv[1], "create");
    if (!listing && !reading && !creating && strcmp(argv[1], "replace")) return DENIED;
    Target t = {.root = argv[2]};
    uintmax_t max_bytes, max_entries;
    if (t.root[0] != '/' || !t.root[1] || !decimal(argv[3], &t.device) || !decimal(argv[4], &t.inode) ||
        !decimal(argv[6], &max_bytes) || max_bytes >= SSIZE_MAX ||
        !decimal(argv[7], &max_entries) || max_entries > SIZE_MAX) return DENIED;
    t.max_bytes = (size_t)max_bytes;
    t.max_entries = (size_t)max_entries;
    const char *relative = argv[5];
    if (*relative == '/' || strlcpy(t.directory, relative, sizeof(t.directory)) >= sizeof(t.directory)) return DENIED;
    if (listing) {
        if (!strcmp(relative, ".")) *t.directory = '\0';
    } else {
        char *slash = strrchr(t.directory, '/');
        t.name = slash ? slash + 1 : relative;
        if (!component(t.name)) return DENIED;
        if (slash) *slash = '\0';
        else *t.directory = '\0';
    }
    int dir = walk(&t);
    if (dir < 0) return DENIED;
    if (listing) return list(&t, dir);

    struct stat before = {0};
    int file = -1;
    if (fstatat(dir, t.name, &before, AT_SYMLINK_NOFOLLOW)) {
        if (errno != ENOENT) return DENIED;
        if (!creating) return MISSING;
        memset(&before, 0, sizeof(before));
    } else {
        if (creating || !regular(&t, &before) || (!reading && (before.st_uid != geteuid() || before.st_flags))) return DENIED;
        file = openat(dir, t.name, (reading ? O_RDONLY : O_RDWR) | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
        if (file < 0 || flock(file, (reading ? LOCK_SH : LOCK_EX) | LOCK_NB) || !unchanged(&t, file, &before)) return DENIED;
    }
    size_t length = (size_t)before.st_size;
    unsigned char *bytes = malloc((reading ? length : t.max_bytes) + 1);
    if (!bytes) return DENIED;
    if (!reading) return publish(&t, dir, file, &before, bytes);
    if (!read_all(file, bytes, length) || !unchanged(&t, file, &before) ||
        !same_directory(&t, dir) || !same_name(dir, t.name, &before)) return DENIED;
    return fwrite(bytes, 1, length, stdout) == length && !fflush(stdout) ? OK : DENIED;
}
