#import <Cocoa/Cocoa.h>
#import "WorkNotice.h"

void OpenWorkWindow(void);
void CloseWorkWindow(void);
BOOL ConfirmWorkQuit(void);
void CancelWorkQuit(void);
void SetWorkNoticeHandler(void (^handler)(WorkNoticeKind));
void FlushWorkDrafts(void (^completion)(BOOL saved));
