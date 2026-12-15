#import <Foundation/Foundation.h>

// Automatic Markdown image loads use a verified checkout and bounded image files.
FOUNDATION_EXPORT NSURL *WorkLinkDestination(NSString *href, NSArray<NSString *> *roots, BOOL image);
FOUNDATION_EXPORT NSData *WorkPreviewImageData(NSURL *file, NSString **mime);
FOUNDATION_EXPORT NSData *WorkImageData(NSURL *file, NSString **mime);

// Explicit workbench previews use the current account's filesystem access.
FOUNDATION_EXPORT NSURL *WorkPreviewURL(NSString *href);
// A file link may also resolve to a folder. A tree request must be a folder.
FOUNDATION_EXPORT NSDictionary *WorkReadPreview(NSString *href, BOOL directory, NSInteger page);
