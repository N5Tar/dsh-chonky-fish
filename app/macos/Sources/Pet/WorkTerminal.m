#import "WorkTerminal.h"
#import "PetBuildConfig.h"
#import <fcntl.h>
#import <pwd.h>
#import <spawn.h>
#import <sys/ioctl.h>
#import <sys/wait.h>
#import <util.h>

// Only the interactive shell is spawned. No command strings, login secrets,
// work-host pipes or inherited environment overrides cross this boundary.
static int StartShell(NSString *cwd, struct winsize size, pid_t *pid) {
    struct passwd *user = getpwuid(getuid());
    NSString *shell = user && user->pw_shell[0] ? @(user->pw_shell) : @"/bin/zsh";
    NSDictionary *env = NSProcessInfo.processInfo.environment;
    NSMutableDictionary *values = [@{@"HOME":NSHomeDirectory(), @"USER":NSUserName(), @"LOGNAME":NSUserName(),
        @"PATH":@"/usr/bin:/bin:/usr/sbin:/sbin", @"LANG":@"en_US.UTF-8", @"PWD":cwd, @"SHELL":shell,
        @"TERM":@"xterm-256color", @"COLORTERM":@"truecolor", @"TERM_PROGRAM":@"ChonkyFish"} mutableCopy];
    for (NSString *name in @[@"HOME", @"USER", @"LOGNAME", @"LANG", @"LC_ALL", @"LC_CTYPE", @"TMPDIR", @"PATH", @"SSH_AUTH_SOCK"]) {
        if ([env[name] length]) values[name] = env[name];
    }
    NSMutableArray<NSString *> *entries = [NSMutableArray array];
    for (NSString *key in values) [entries addObject:[NSString stringWithFormat:@"%@=%@", key, values[key]]];
    char *envp[entries.count + 1];
    for (NSUInteger i = 0; i < entries.count; ++i) envp[i] = (char *)entries[i].UTF8String;
    envp[entries.count] = NULL;
    NSURL *helper = [NSBundle.mainBundle URLForAuxiliaryExecutable:@CHONKYFISH_WORK_SHELL];
    if (!helper) return -1;
    char *argv[] = { (char *)helper.fileSystemRepresentation, NULL };
    int master, slave;
    if (openpty(&master, &slave, NULL, NULL, &size) != 0) return -1;
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attributes;
    int rc = fcntl(master, F_SETFL, O_NONBLOCK) < 0 ? errno : 0;
    if (!rc) rc = posix_spawn_file_actions_init(&actions);
    if (!rc) {
        rc = posix_spawnattr_init(&attributes);
        if (!rc) {
            sigset_t mask, defaults;
            sigemptyset(&mask);
            sigfillset(&defaults);
            rc = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT |
                                          POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
            if (!rc) rc = posix_spawnattr_setsigmask(&attributes, &mask);
            if (!rc) rc = posix_spawnattr_setsigdefault(&attributes, &defaults);
            if (!rc) rc = posix_spawn_file_actions_addchdir_np(&actions, cwd.fileSystemRepresentation);
            if (!rc) rc = posix_spawn_file_actions_adddup2(&actions, slave, STDIN_FILENO);
            if (!rc) rc = posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDOUT_FILENO);
            if (!rc) rc = posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDERR_FILENO);
            if (!rc) rc = posix_spawn(pid, argv[0], &actions, &attributes, argv, envp);
            posix_spawnattr_destroy(&attributes);
        }
        posix_spawn_file_actions_destroy(&actions);
    }
    close(slave);
    if (rc) { close(master); return -1; }
    return master;
}

@interface WorkShell : NSObject
@property(nonatomic) int fd;
@property(nonatomic, strong) dispatch_source_t reader, writer;
@property(nonatomic, strong) NSMutableData *pending;
@property(nonatomic) NSUInteger offset;
@property(nonatomic) BOOL delivering;
@end

@implementation WorkShell
- (void)stop {
    if (!_reader) return;
    if (_delivering) dispatch_resume(_reader);
    if (_writer) dispatch_source_cancel(_writer);
    dispatch_source_cancel(_reader);
    _reader = _writer = nil;
}

- (void)flush {
    while (_offset < _pending.length) {
        ssize_t n = write(_fd, (const char *)_pending.bytes + _offset, _pending.length - _offset);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN) {
            if (_writer) return;
            _writer = dispatch_source_create(DISPATCH_SOURCE_TYPE_WRITE, _fd, 0, dispatch_get_main_queue());
            __weak WorkShell *weakSelf = self;
            dispatch_source_set_event_handler(_writer, ^{ [weakSelf flush]; });
            dispatch_resume(_writer);
            return;
        }
        if (n <= 0) break;
        _offset += n;
    }
    if (_writer) dispatch_source_cancel(_writer);
    _writer = nil;
    _pending = nil;
    _offset = 0;
}
@end

@implementation WorkTerminal {
    NSMutableDictionary<NSString *, WorkShell *> *_shells;
}

- (instancetype)init {
    if ((self = [super init])) _shells = [NSMutableDictionary dictionary];
    return self;
}

- (void)start:(int)fd pid:(pid_t)pid tab:(NSString *)key web:(WKWebView *)web {
    WorkShell *shell = [WorkShell new];
    shell.fd = fd;
    _shells[key] = shell;
    dispatch_source_t exited = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, pid, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
    dispatch_source_set_event_handler(exited, ^{
        while (waitpid(pid, NULL, 0) == -1 && errno == EINTR) {}
        dispatch_source_cancel(exited);
    });
    dispatch_resume(exited);
    __weak WorkTerminal *weakSelf = self;
    __weak WKWebView *weakWeb = web;
    __weak WorkShell *weakShell = shell;
    shell.reader = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, fd, 0, dispatch_get_main_queue());
    dispatch_source_set_cancel_handler(shell.reader, ^{ close(fd); });
    dispatch_source_set_event_handler(shell.reader, ^{
        WorkShell *s = weakShell;
        WorkTerminal *owner = weakSelf;
        if (!s.reader || !owner || owner->_shells[key] != s) return;
        uint8_t bytes[32768];
        ssize_t n = read(fd, bytes, sizeof bytes);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) return;
        if (n <= 0) {
            [s stop];
            [owner->_shells removeObjectForKey:key];
        } else {
            // One in-flight chunk per PTY, including when WebKit is suspended.
            s.delivering = YES;
            dispatch_suspend(s.reader);
        }
        NSString *chunk = n > 0 ? [[NSData dataWithBytes:bytes length:n] base64EncodedStringWithOptions:0] : @"";
        [weakWeb callAsyncJavaScript:@"window.workTerminalOutput?.(tab, chunk)" arguments:@{@"tab":key, @"chunk":chunk}
            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *error) {
                if (!s.reader || !s.delivering) return;
                s.delivering = NO;
                dispatch_resume(s.reader);
            }];
    });
    dispatch_resume(shell.reader);
}

- (void)handle:(NSDictionary *)body web:(WKWebView *)web directory:(NSString *)directory
         reply:(void (^)(id, NSString *))reply {
    NSString *key = body[@"tab"], *action = body[@"action"];
    if (![key isKindOfClass:NSString.class] || ![[NSUUID alloc] initWithUUIDString:key]) {
        reply(nil, @"无效的终端标签。"); return;
    }
    WorkShell *shell = _shells[key];
    if ([action isEqual:@"close"]) {
        [shell stop];
        [_shells removeObjectForKey:key];
    } else if ([action isEqual:@"open"] || [action isEqual:@"resize"]) {
        NSNumber *cols = body[@"cols"], *rows = body[@"rows"];
        if (![cols isKindOfClass:NSNumber.class] || ![rows isKindOfClass:NSNumber.class] ||
            cols.integerValue <= 0 || cols.integerValue > USHRT_MAX || rows.integerValue <= 0 || rows.integerValue > USHRT_MAX) {
            reply(nil, @"无效的终端大小。"); return;
        }
        struct winsize size = { .ws_col = cols.unsignedShortValue, .ws_row = rows.unsignedShortValue };
        if ([action isEqual:@"open"]) {
            if (!directory.absolutePath || ![body[@"cwd"] isEqual:directory] || shell) {
                reply(nil, @"工作目录已变化，请重新打开终端。"); return;
            }
            if (_shells.count >= CHONKYFISH_WORK_TERMINAL_SESSIONS) { reply(nil, @"请先关闭部分终端。"); return; }
            pid_t pid;
            int fd = StartShell(directory, size, &pid);
            if (fd < 0) { reply(nil, @"无法在当前工作目录启动终端。"); return; }
            [self start:fd pid:pid tab:key web:web];
        } else if (shell) ioctl(shell.fd, TIOCSWINSZ, &size);
    } else if (shell && [action isEqual:@"write"] && [body[@"text"] isKindOfClass:NSString.class]) {
        NSData *data = [body[@"text"] dataUsingEncoding:[body[@"binary"] isEqual:@YES] ? NSISOLatin1StringEncoding : NSUTF8StringEncoding];
        if (!data || shell.pending.length + data.length > CHONKYFISH_WORK_TERMINAL_PENDING) {
            reply(nil, @"终端输入过长，请分段粘贴。"); return;
        }
        if (!shell.pending) shell.pending = [NSMutableData data];
        [shell.pending appendData:data];
        [shell flush];
    } else { reply(nil, @"终端已退出。"); return; }
    reply(@YES, nil);
}

- (void)reset {
    for (WorkShell *shell in _shells.allValues) [shell stop];
    [_shells removeAllObjects];
}
- (void)dealloc { [self reset]; }
@end
