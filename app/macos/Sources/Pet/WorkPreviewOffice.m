#import "WorkPreviewOffice.h"
#import "PetBuildConfig.h"
#import <sys/stat.h>

// The macOS SDK ships libarchive.tbd and its man pages but not archive.h.
// Only the ZIP reader is enabled. No filesystem or external filter APIs.
struct archive;
struct archive_entry;
extern struct archive *archive_read_new(void);
extern int archive_read_support_format_zip_seekable(struct archive *);
extern int archive_read_open_memory(struct archive *, const void *, size_t);
extern int archive_read_next_header(struct archive *, struct archive_entry **);
extern const char *archive_entry_pathname(struct archive_entry *);
extern mode_t archive_entry_filetype(struct archive_entry *);
extern int64_t archive_entry_size(struct archive_entry *);
extern ssize_t archive_read_data(struct archive *, void *, size_t);
extern int archive_read_free(struct archive *);

// Keep only the text-bearing parts. Ignore relationships, macros, objects,
// hyperlinks, formulas and media. No archive path is ever opened or extracted.
static NSDictionary *ReadParts(struct archive *zip, NSString *extension) {
    NSString *pattern = [extension isEqual:@"docx"] ? @"word/document\\.xml" :
        [extension isEqual:@"pptx"] ? @"ppt/slides/slide[0-9]+\\.xml" :
        @"xl/(sharedStrings|worksheets/sheet[0-9]+)\\.xml";
    NSRegularExpression *allowed = [NSRegularExpression regularExpressionWithPattern:
        [NSString stringWithFormat:@"\\A%@\\z", pattern] options:0 error:NULL];
    NSMutableDictionary *parts = [NSMutableDictionary dictionary];
    NSUInteger count = 0, remaining = CHONKYFISH_WORK_PREVIEW_BYTES;
    struct archive_entry *entry;
    int status;
    while ((status = archive_read_next_header(zip, &entry)) == 0) {
        if (++count > CHONKYFISH_WORK_MAX_ENTRIES) return nil;
        const char *name = archive_entry_pathname(entry);
        if (!name || archive_entry_filetype(entry) != S_IFREG) continue;
        NSString *key = [NSString stringWithUTF8String:name];
        if (!key || ![allowed firstMatchInString:key options:0 range:NSMakeRange(0, key.length)]) continue;
        int64_t length = archive_entry_size(entry);
        if (parts[key] || length <= 0 || (uint64_t)length > remaining) return nil;
        remaining -= (NSUInteger)length;
        // Ask for one additional byte so a false size or CRC error fails closed.
        NSMutableData *xml = [NSMutableData dataWithLength:(NSUInteger)length + 1];
        if (archive_read_data(zip, xml.mutableBytes, xml.length) != length) return nil;
        xml.length = (NSUInteger)length;
        parts[key] = xml;
    }
    return status == 1 && parts.count ? parts : nil; // ARCHIVE_EOF
}

@interface WorkOfficeText : NSObject <NSXMLParserDelegate>
- (NSString *)read:(NSDictionary<NSString *, NSData *> *)parts;
@end

@implementation WorkOfficeText {
    NSMutableString *_output;
    NSMutableArray<NSString *> *_strings;
    NSMutableString *_cell;
    BOOL _collecting, _lookup;
}

- (NSString *)read:(NSDictionary<NSString *, NSData *> *)parts {
    _output = [NSMutableString stringWithString:@"纯文字预览\n"];
    _strings = [NSMutableArray array];
    NSString *shared = @"xl/sharedStrings.xml";
    NSMutableArray *keys = [parts.allKeys mutableCopy];
    [keys removeObject:shared];
    if (!keys.count) return nil;
    [keys sortUsingSelector:@selector(localizedStandardCompare:)];
    if (parts[shared]) [keys insertObject:shared atIndex:0];
    for (NSString *key in keys) {
        @autoreleasepool {
            NSData *bytes = parts[key];
            // Accept UTF-8 XML only, reject DTDs before expansion, and disable
            // external entity loading independently at the parser boundary.
            NSString *xml = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
            if (!xml || [xml containsString:@"\0"] || [xml containsString:@"<!DOCTYPE"] ||
                [xml containsString:@"<!ENTITY"]) return nil;
            if ([key hasPrefix:@"ppt/"] || [key hasPrefix:@"xl/worksheets/"])
                [_output appendFormat:@"\n%@\n", key.lastPathComponent.stringByDeletingPathExtension];
            NSXMLParser *parser = [[NSXMLParser alloc] initWithData:bytes];
            parser.delegate = self;
            parser.shouldProcessNamespaces = YES;
            parser.shouldResolveExternalEntities = NO;
            parser.externalEntityResolvingPolicy = NSXMLParserResolveExternalEntitiesNever;
            if (![parser parse] || _cell || _output.length > CHONKYFISH_WORK_PREVIEW_BYTES) return nil;
        }
    }
    if (_output.length <= [@"纯文字预览\n" length] ||
        [_output lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > CHONKYFISH_WORK_PREVIEW_BYTES) return nil;
    return _output;
}

- (void)parser:(NSXMLParser *)parser didStartElement:(NSString *)tag namespaceURI:(NSString *)uri
    qualifiedName:(NSString *)name attributes:(NSDictionary *)attributes {
    if ([tag isEqual:@"si"] || [tag isEqual:@"c"]) {
        if (_cell) { [parser abortParsing]; return; }
        _cell = [NSMutableString string];
        _lookup = [attributes[@"t"] isEqual:@"s"];
        if ([tag isEqual:@"c"] && attributes[@"r"]) [_output appendFormat:@"%@ ", attributes[@"r"]];
    } else if ([tag isEqual:@"t"] || [tag isEqual:@"v"]) _collecting = YES;
    else if ([tag isEqual:@"tab"]) [_output appendString:@"\t"];
    else if ([tag isEqual:@"br"]) [_output appendString:@"\n"];
}

- (void)parser:(NSXMLParser *)parser foundCharacters:(NSString *)string {
    if (_collecting) [(_cell ?: _output) appendString:string];
}

- (void)parser:(NSXMLParser *)parser didEndElement:(NSString *)tag namespaceURI:(NSString *)uri
    qualifiedName:(NSString *)name {
    if ([tag isEqual:@"t"] || [tag isEqual:@"v"]) _collecting = NO;
    else if ([tag isEqual:@"p"] || [tag isEqual:@"row"]) [_output appendString:@"\n"];
    else if ([tag isEqual:@"si"]) {
        if (!_cell || _strings.count >= CHONKYFISH_WORK_PREVIEW_BYTES / sizeof(id)) {
            [parser abortParsing];
            return;
        }
        [_strings addObject:[_cell copy]];
        _cell = nil;
    } else if ([tag isEqual:@"c"]) {
        if (!_cell) { [parser abortParsing]; return; }
        NSString *value = _cell;
        if (_lookup && _cell.length) {
            NSUInteger index = _cell.integerValue;
            if (index >= _strings.count || ![_cell isEqual:@(index).stringValue]) { [parser abortParsing]; return; }
            value = _strings[index];
        }
        // Shared strings can amplify a small worksheet into a huge preview.
        if (_output.length + value.length + 1 > CHONKYFISH_WORK_PREVIEW_BYTES) {
            [parser abortParsing];
            return;
        }
        [_output appendString:value];
        [_output appendString:@"\t"];
        _cell = nil;
    }
}
@end

NSString *WorkPreviewOfficeText(NSData *data, NSString *extension) {
    if (data.length < 4 || memcmp(data.bytes, "PK\003\004", 4)) return nil;
    struct archive *zip = archive_read_new();
    if (!zip) return nil;
    NSDictionary *parts = nil;
    if (archive_read_support_format_zip_seekable(zip) == 0 && archive_read_open_memory(zip, data.bytes, data.length) == 0)
        parts = ReadParts(zip, extension);
    archive_read_free(zip);
    return parts ? [[WorkOfficeText new] read:parts] : nil;
}
