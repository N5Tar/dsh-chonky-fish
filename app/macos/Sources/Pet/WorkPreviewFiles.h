#import <Foundation/Foundation.h>

// Explicit workbench previews use the current account's filesystem access.
FOUNDATION_EXPORT NSURL *WorkPreviewURL(NSString *href);
// A file link may also resolve to a folder. A tree request must be a folder.
FOUNDATION_EXPORT NSDictionary *WorkReadPreview(NSString *href, BOOL directory, NSInteger page);
