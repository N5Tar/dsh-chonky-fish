#import "WorkPreviewFiles.h"
#import "PetBuildConfig.h"
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <assert.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

static NSData *TwoPages(void) {
    NSMutableData *bytes = [NSMutableData data];
    CGDataConsumerRef sink = CGDataConsumerCreateWithCFData((__bridge CFMutableDataRef)bytes);
    CGRect bounds = CGRectMake(0, 0, 600, 400);
    CGContextRef pdf = CGPDFContextCreate(sink, &bounds, NULL);
    CGDataConsumerRelease(sink);
    for (NSInteger i = 0; i < 2; i++) {
        CGPDFContextBeginPage(pdf, NULL);
        CGContextSetRGBFillColor(pdf, i, .5, 1, 1);
        CGContextFillRect(pdf, bounds);
        CGPDFContextEndPage(pdf);
    }
    CGPDFContextClose(pdf);
    CGContextRelease(pdf);
    return bytes;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        assert(argc == 2);
        NSString *base = @(argv[1]);
        NSString *root = [base stringByAppendingPathComponent:@"project 你好"];
        NSString *(^path)(NSString *) = ^(NSString *name) { return [root stringByAppendingPathComponent:name]; };
        NSString *(^link)(NSString *) = ^(NSString *name) { return [NSURL fileURLWithPath:path(name) isDirectory:NO].absoluteString; };
        NSDictionary *(^read)(NSString *) = ^(NSString *name) { return WorkReadPreview(link(name), NO, 1); };
        assert(!mkdir(root.fileSystemRepresentation, 0700));
        assert(!mkdir(path(@"docs").fileSystemRepresentation, 0700));
        assert(!mkdir(path(@".git").fileSystemRepresentation, 0700));
        NSString *note = @"docs/笔记 #1 100%.md";
        NSString *markdown = @"# 预览\n点击查看";
        assert([markdown writeToFile:path(note) atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert([read(note)[@"text"] isEqual:markdown]);
        assert(WorkReadPreview(link(note), YES, 1)[@"error"]);
        assert([read(@"docs")[@"kind"] isEqual:@"directory"]);
        assert([read(@"docs")[@"entries"][0][@"name"] isEqual:note.lastPathComponent]);
        assert([@"" writeToFile:path(@"empty") atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert([read(@"empty")[@"text"] isEqual:@""]);
        assert([markdown writeToFile:path(@"中.txt") atomically:NO encoding:NSUTF16StringEncoding error:NULL]);
        assert([read(@"中.txt")[@"text"] isEqual:markdown]);
        assert([@"<svg><script>bad()</script></svg>" writeToFile:path(@"icon.svg") atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert([read(@"icon.svg")[@"kind"] isEqual:@"text"]);
        NSData *binary = [NSData dataWithBytes:"A\0B" length:3];
        assert([binary writeToFile:path(@"x.bin") atomically:NO]);
        assert([read(@"x.bin")[@"kind"] isEqual:@"unsupported"]);
        assert([markdown writeToFile:path(@".gitignore") atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert([read(@".gitignore")[@"text"] isEqual:markdown]);
        int large = open(path(@"big").fileSystemRepresentation, O_CREAT | O_WRONLY, 0600);
        assert(large >= 0 && !ftruncate(large, CHONKYFISH_WORK_PREVIEW_BYTES + 1));
        close(large);
        assert([read(@"big")[@"kind"] isEqual:@"quicklook"]);

        NSString *outside = [base stringByAppendingPathComponent:@"project 你好-old"];
        assert(!mkdir(outside.fileSystemRepresentation, 0700));
        NSString *secret = [outside stringByAppendingPathComponent:@"private"];
        assert([binary writeToFile:secret atomically:NO]);
        assert(!symlink(secret.fileSystemRepresentation, path(@"alias").fileSystemRepresentation));
        assert(!symlink(outside.fileSystemRepresentation, path(@"nested").fileSystemRepresentation));
        assert(!symlink(root.fileSystemRepresentation, path(@"inside").fileSystemRepresentation));
        assert(!linkat(AT_FDCWD, secret.fileSystemRepresentation, AT_FDCWD, path(@"shared").fileSystemRepresentation, 0));
        assert(!mkfifo(path(@"pipe").fileSystemRepresentation, 0600));
        assert([binary writeToFile:path(@".env") atomically:NO]);
        assert([binary writeToFile:path(@".git/config") atomically:NO]);
        for (NSString *name in @[@"alias", @"nested/private", @"inside/docs", @"shared", @".env", @".git/config"])
            assert(read(name)[@"kind"]);
        assert(read(@"pipe")[@"error"]);
        NSDictionary *list = WorkReadPreview(link(@""), YES, 1);
        assert([list[@"kind"] isEqual:@"directory"]);
        assert([list[@"entries"][0][@"directory"] boolValue]);
        NSArray *names = [list[@"entries"] valueForKey:@"name"];
        assert([names containsObject:@".env"] && [names containsObject:@"nested"] && ![names containsObject:@"pipe"]);
        assert(![list[@"truncated"] boolValue]);
        NSString *prefix = [link(@"") stringByAppendingString:@"/"];
        for (NSString *suffix in @[@"docs/../empty", @"%2E%2e/empty", @"%00", @"docs%2Fempty", @"empty?x", @"empty#x", @"missing"])
            assert(WorkReadPreview([prefix stringByAppendingString:suffix], NO, 1)[@"error"]);
        assert(WorkReadPreview([NSURL fileURLWithPath:secret].absoluteString, NO, 1)[@"kind"]);
        assert(WorkReadPreview([link(@"empty") stringByReplacingOccurrencesOfString:@"file://" withString:@"file://server"], NO, 1)[@"error"]);

        assert([TwoPages() writeToFile:path(@"notes.pdf") atomically:NO]);
        NSDictionary *first = read(@"notes.pdf");
        NSDictionary *second = WorkReadPreview(link(@"notes.pdf"), NO, 2);
        assert([first[@"kind"] isEqual:@"pdf"] && [first[@"pages"] integerValue] == 2);
        assert([second[@"page"] integerValue] == 2 && ![first[@"data"] isEqual:second[@"data"]]);
        assert(WorkReadPreview(link(@"notes.pdf"), NO, 3)[@"error"]);
        NSData *png = [[NSData alloc] initWithBase64EncodedString:[first[@"data"] componentsSeparatedByString:@","].lastObject options:0];
        CGImageSourceRef decoded = CGImageSourceCreateWithData((__bridge CFDataRef)png, NULL);
        assert(decoded);
        CGImageRef image = CGImageSourceCreateImageAtIndex(decoded, 0, NULL);
        assert(image && CGImageGetWidth(image) == CHONKYFISH_WORK_PREVIEW_EDGE);
        CGImageRelease(image);
        CFRelease(decoded);
        assert([png writeToFile:path(@"one.png") atomically:NO]);
        assert([read(@"one.png")[@"kind"] isEqual:@"image"]);
        assert([read(@"one.png")[@"data"] isEqual:first[@"data"]]);
        assert([png writeToFile:path(@"one.jpg") atomically:NO]);
        assert([read(@"one.jpg")[@"kind"] isEqual:@"unsupported"]);
        assert([[NSData dataWithBytes:"RIFF0000WAVE" length:12] writeToFile:path(@"a.wav") atomically:NO]);
        assert([read(@"a.wav")[@"kind"] isEqual:@"audio"]);
        assert([[NSData dataWithBytes:"\0\0\0\030ftypmp42" length:12] writeToFile:path(@"b.mp4") atomically:NO]);
        assert([read(@"b.mp4")[@"kind"] isEqual:@"video"]);
        for (NSInteger i = 0; i <= CHONKYFISH_WORK_MAX_ENTRIES; i++)
            assert([binary writeToFile:path([NSString stringWithFormat:@"docs/%ld.bin", (long)i]) atomically:NO]);
        NSDictionary *overflow = read(@"docs");
        assert([overflow[@"entries"] count] == CHONKYFISH_WORK_MAX_ENTRIES && [overflow[@"truncated"] boolValue]);
        NSString *office = [base stringByAppendingPathComponent:@"office"];
        NSDictionary *(^document)(NSString *) = ^(NSString *name) {
            NSURL *url = [NSURL fileURLWithPath:[office stringByAppendingPathComponent:name]];
            return WorkReadPreview(url.absoluteString, NO, 1);
        };
        assert([document(@"test.docx")[@"text"] isEqual:@"纯文字预览\n你好 & 文档\n"]);
        NSString *slides = document(@"test.pptx")[@"text"];
        assert([slides rangeOfString:@"第一段"].location < [slides rangeOfString:@"第二段"].location);
        NSString *table = document(@"test.xlsx")[@"text"];
        assert([table containsString:@"A1 共享文本\tC1 3.14"] && ![table containsString:@"private"]);
        for (NSString *name in @[@"entities.docx", @"malformed.docx", @"wrong.xlsx", @"oversize.docx"])
            assert([document(name)[@"kind"] isEqual:@"unsupported"]);
        assert(access([base stringByAppendingPathComponent:@"escaped"].fileSystemRepresentation, F_OK) != 0);
        puts("PASS bounded in-memory Office text extraction, shared cells, rejected DTDs and malformed XML");
        puts("PASS local file preview, external paths, hidden files, links, media, PDF and device checks");
    }
    return 0;
}
