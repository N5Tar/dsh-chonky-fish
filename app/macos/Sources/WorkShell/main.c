#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <unistd.h>

// posix_spawn started a new session and attached the slave to fd 0..2.
// Darwin needs an explicit controlling tty for job control in zsh.
int main(void) {
    const char *shell = getenv("SHELL");
    if (!shell || shell[0] != '/' || !isatty(STDIN_FILENO)) return 1;
    if (ioctl(STDIN_FILENO, TIOCSCTTY, 0) != 0 || tcsetpgrp(STDIN_FILENO, getpgrp()) != 0) {
        perror("controlling tty");
        return 1;
    }
    execl(shell, shell, "-l", (char *)NULL);
    perror("login shell");
    return 1;
}
