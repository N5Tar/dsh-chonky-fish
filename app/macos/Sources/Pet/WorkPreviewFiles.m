#import "WorkPreviewFiles.h"
#import "WorkPreviewOffice.h"
#import "PetBuildConfig.h"
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <dirent.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

// Only use existing files inside a host-validated checkout. Check both the
// clicked path and the resolved target, including links in parent directories.
NSURL *WorkLinkDestination(NSString *href, NSArray<NSString *> *roots, BOOL image) {
    NSString *decoded = href.stringByRemovingPercentEncoding;
    if (!decoded || [decoded rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [decoded rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return nil;
    NSURLComponents *url = [NSURLComponents componentsWithString:href];
    if (url.user || url.password) return nil;
    NSString *scheme = url.scheme.lowercaseString;
    if (!image && ([scheme isEqual:@"https"] || [scheme isEqual:@"http"])) return url.host.length ? url.URL : nil;
    if (![scheme isEqual:(image ? @CHONKYFISH_WORK_IMAGE_SCHEME : @"file")] || url.host.length || url.port || url.query) return nil;
    NSString *path = url.path;
    if (![path hasPrefix:@"/"] || path.length > CHONKYFISH_WORK_MAX_PATH ||
        [path.pathComponents containsObject:@".."] || [path.pathComponents containsObject:@"."]) return nil;
    for (NSString *root in roots) {
        if (![root isKindOfClass:NSString.class] || root.length <= 1 || !root.absolutePath) continue;
        NSString *prefix = [root stringByAppendingString:@"/"];
        if (![path hasPrefix:prefix] && ![path isEqual:root]) continue;
        char resolved[PATH_MAX];
        if (!realpath(path.fileSystemRepresentation, resolved)) return nil;
        NSString *target = @(resolved);
        if ([target hasPrefix:prefix] || [target isEqual:root]) return [NSURL fileURLWithPath:target];
    }
    return nil;
}

static NSString *MediaType(NSString *extension, NSData *data);

// Never follow a replacement symlink between validation and opening the file.
// Read a bounded regular file, with a matching extension and raster signature.
NSData *WorkImageData(NSURL *file, NSString **mime) {
    NSString *ext = file.pathExtension.lowercaseString;
    if (![@[@"png", @"jpg", @"jpeg", @"gif", @"webp"] containsObject:ext]) return nil;
    return WorkPreviewImageData(file, mime);
}

// The viewer can decode more formats than the composer's CLI attachment set.
NSData *WorkPreviewImageData(NSURL *file, NSString **mime) {
    NSString *ext = file.pathExtension.lowercaseString;
    if (![@[@"png", @"jpg", @"jpeg", @"jfif", @"gif", @"webp", @"tif", @"tiff", @"avif", @"heic",
           @"heif", @"ico", @"bmp", @"svg"] containsObject:ext]) return nil;
    int fd = open(file.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK);
    if (fd < 0) return nil;
    struct stat info;
    if (fstat(fd, &info) || !S_ISREG(info.st_mode) || info.st_nlink != 1 ||
        info.st_size < 12 || info.st_size > CHONKYFISH_WORK_MAX_IMAGE_BYTES) {
        close(fd);
        return nil;
    }
    NSFileHandle *handle = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
    NSUInteger size = (NSUInteger)info.st_size;
    NSData *data = [handle readDataUpToLength:size error:NULL];
    [handle closeAndReturnError:NULL];
    if (data.length != size) return nil;
    // As in the file inspector, SVG stays an isolated WebKit image document.
    // Never load it as a page or interpolate it into the workbench DOM.
    if ([ext isEqual:@"svg"]) {
        NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        if (!text || [text rangeOfString:@"<svg"].location == NSNotFound) return nil;
        *mime = @"image/svg+xml";
    } else {
        *mime = MediaType(ext, data);
        if (![*mime hasPrefix:@"image/"]) return nil;
    }
    return data;
}

static NSDictionary *Unavailable(void) {
    return @{@"error": @"无法读取文件，请检查路径和 macOS 访问权限。"};
}

// Only the trusted workbench can request explicit previews. Automatic image
// requests still use the checkout-scoped image scheme in WorkFilePanel.
NSURL *WorkPreviewURL(NSString *href) {
    if (![href isKindOfClass:NSString.class] || ![href hasPrefix:@"file:///"]) return nil;
    NSURLComponents *url = [NSURLComponents componentsWithString:href];
    if (!url || url.host.length || url.user || url.password || url.port || url.query || url.fragment ||
        [url.percentEncodedPath.lowercaseString containsString:@"%2f"]) return nil;
    NSString *path = url.path;
    if (![path hasPrefix:@"/"] || [path hasPrefix:@"//"] || [path containsString:@"\\"] ||
        [path.pathComponents containsObject:@".."] || [path.pathComponents containsObject:@"."] ||
        [path rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if ([path hasPrefix:@"/~/"]) path = [[path substringFromIndex:1] stringByExpandingTildeInPath];
    return [NSURL fileURLWithPath:path isDirectory:NO];
}

static BOOL Readable(const struct stat *info) {
    return S_ISDIR(info->st_mode) || S_ISREG(info->st_mode);
}

static NSDictionary *ReadDirectory(int fd) {
    // fdopendir takes ownership of its descriptor. Keep the original for revalidation.
    int copy = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    if (copy < 0) return Unavailable();
    DIR *stream = fdopendir(copy);
    if (!stream) { close(copy); return Unavailable(); }
    NSMutableArray *entries = [NSMutableArray array];
    BOOL truncated = NO, failed = NO;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(stream);
        if (!entry) { failed = errno != 0; break; }
        @autoreleasepool {
            NSString *name = [NSString stringWithUTF8String:entry->d_name];
            struct stat child;
            if (!name.length || [name isEqual:@"."] || [name isEqual:@".."] ||
                fstatat(fd, entry->d_name, &child, 0) || !Readable(&child)) continue;
            if (entries.count >= CHONKYFISH_WORK_MAX_ENTRIES) { truncated = YES; break; }
            [entries addObject:@{@"name":name, @"directory":@(S_ISDIR(child.st_mode))}];
        }
    }
    closedir(stream);
    if (failed) return Unavailable();
    [entries sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        NSComparisonResult order = [b[@"directory"] compare:a[@"directory"]];
        return order ?: [a[@"name"] localizedStandardCompare:b[@"name"]];
    }];
    return @{@"kind":@"directory", @"entries":entries, @"truncated":@(truncated)};
}

static NSString *DataURI(NSString *mime, NSData *data) {
    return [NSString stringWithFormat:@"data:%@;base64,%@", mime, [data base64EncodedStringWithOptions:0]];
}

// Draw the crop box at a bounded resolution regardless of the PDF's page units.
static NSData *PagePNG(CGPDFPageRef sheet) {
    CGRect crop = sheet ? CGPDFPageGetBoxRect(sheet, kCGPDFCropBox) : CGRectZero;
    if (CGRectIsEmpty(crop) || CGRectIsInfinite(crop) || !isfinite(crop.origin.x) ||
        !isfinite(crop.origin.y) || !isfinite(crop.size.width) || !isfinite(crop.size.height)) return nil;
    CGFloat scale = CHONKYFISH_WORK_PREVIEW_EDGE / MAX(crop.size.width, crop.size.height);
    if (!isfinite(scale)) return nil;
    BOOL rotate = CGPDFPageGetRotationAngle(sheet) % 180 != 0;
    size_t w = MAX(1, round((rotate ? crop.size.height : crop.size.width) * scale));
    size_t h = MAX(1, round((rotate ? crop.size.width : crop.size.height) * scale));
    CGRect target = CGRectMake(0, 0, w, h);
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, rgb, kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(rgb);
    if (!ctx) return nil;
    CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
    CGContextFillRect(ctx, target);
    CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(sheet, kCGPDFCropBox, target, 0, true));
    CGContextDrawPDFPage(ctx, sheet);
    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (!image) return nil;
    NSMutableData *png = [NSMutableData data];
    CGImageDestinationRef out = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)png,
        CFSTR("public.png"), 1, NULL);
    if (out) CGImageDestinationAddImage(out, image, NULL);
    BOOL saved = out && CGImageDestinationFinalize(out);
    if (out) CFRelease(out);
    CGImageRelease(image);
    return saved && png.length <= CHONKYFISH_WORK_PREVIEW_BYTES ? png : nil;
}

// Render one page from the bounded bytes already read. No file URL, plug-in,
// embedded document actions or link navigation are handed to the workbench.
static NSDictionary *RenderPDF(NSData *data, NSInteger page) {
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
    if (!provider) return Unavailable();
    CGPDFDocumentRef pdf = CGPDFDocumentCreateWithProvider(provider);
    CGDataProviderRelease(provider);
    if (!pdf) return @{@"error":@"无法打开这个 PDF 文件。"};
    size_t pages = CGPDFDocumentGetNumberOfPages(pdf);
    BOOL locked = !CGPDFDocumentIsUnlocked(pdf);
    NSData *png = nil;
    if (!locked && page > 0 && (NSUInteger)page <= pages) png = PagePNG(CGPDFDocumentGetPage(pdf, (size_t)page));
    CGPDFDocumentRelease(pdf);
    if (!png) return @{@"error":locked ? @"此 PDF 需要密码。" : @"无法显示这一页。"};
    return @{@"kind":@"pdf", @"data":DataURI(@"image/png", png), @"page":@(page), @"pages":@(pages)};
}

static NSString *MediaType(NSString *extension, NSData *data) {
    if (data.length < 12) return nil;
    const unsigned char *b = data.bytes;
    if ([extension isEqual:@"png"] && !memcmp(b, "\x89PNG\r\n\x1a\n", 8)) return @"image/png";
    if ([extension isEqual:@"bmp"] && !memcmp(b, "BM", 2)) return @"image/bmp";
    if ([extension isEqual:@"ico"] && !memcmp(b, "\x00\x00\x01\x00", 4)) return @"image/x-icon";
    if (([extension isEqual:@"jpg"] || [extension isEqual:@"jpeg"] || [extension isEqual:@"jfif"]) && !memcmp(b, "\xff\xd8\xff", 3)) return @"image/jpeg";
    if ([extension isEqual:@"gif"] && (!memcmp(b, "GIF87a", 6) || !memcmp(b, "GIF89a", 6))) return @"image/gif";
    if (([extension isEqual:@"tif"] || [extension isEqual:@"tiff"]) &&
        (!memcmp(b, "II*\0", 4) || !memcmp(b, "MM\0*", 4))) return @"image/tiff";
    if (!memcmp(b, "RIFF", 4)) {
        if ([extension isEqual:@"webp"] && !memcmp(b+8, "WEBP", 4)) return @"image/webp";
        if ([extension isEqual:@"wav"] && !memcmp(b+8, "WAVE", 4)) return @"audio/wav";
    }
    if (!memcmp(b+4, "ftyp", 4)) {
        if ([extension isEqual:@"mp4"] || [extension isEqual:@"m4v"]) return @"video/mp4";
        if ([extension isEqual:@"mov"]) return @"video/quicktime";
        if ([extension isEqual:@"m4a"]) return @"audio/mp4";
        if ([extension isEqual:@"avif"] && !memcmp(b+8, "avif", 4)) return @"image/avif";
        if (([extension isEqual:@"heic"] || [extension isEqual:@"heif"]) &&
            (!memcmp(b+8, "heic", 4) || !memcmp(b+8, "heix", 4) || !memcmp(b+8, "mif1", 4))) return @"image/heic";
    }
    if ([extension isEqual:@"webm"] && !memcmp(b, "\x1a\x45\xdf\xa3", 4)) return @"video/webm";
    if ([extension isEqual:@"mp3"] && (!memcmp(b, "ID3", 3) || (b[0] == 0xff && (b[1] & 0xe0) == 0xe0))) return @"audio/mpeg";
    if ([extension isEqual:@"flac"] && !memcmp(b, "fLaC", 4)) return @"audio/flac";
    return nil;
}

static NSDictionary *FilePreview(NSData *data, NSString *extension, NSInteger page) {
    if ([extension isEqual:@"pdf"] && data.length >= 5 && !memcmp(data.bytes,"%PDF-",5)) return RenderPDF(data, page);
    if ([@[@"docx", @"pptx", @"xlsx"] containsObject:extension]) {
        NSString *preview = WorkPreviewOfficeText(data, extension);
        return preview ? @{@"kind":@"text", @"text":preview} : @{@"kind":@"unsupported"};
    }
    NSString *mime = MediaType(extension, data);
    if (mime) return @{@"kind":[mime componentsSeparatedByString:@"/"].firstObject, @"data":DataURI(mime, data)};
    NSStringEncoding encoding = NSUTF8StringEncoding;
    const unsigned char *b = data.bytes;
    if (data.length >= 2 && ((!memcmp(b, "\xff\xfe", 2)) || (!memcmp(b, "\xfe\xff", 2)))) encoding = NSUTF16StringEncoding;
    NSString *text = [[NSString alloc] initWithData:data encoding:encoding];
    if (!text || [text containsString:@"\0"]) return @{@"kind":@"unsupported"};
    return @{@"kind":@"text", @"text":text};
}

NSDictionary *WorkReadPreview(NSString *href, BOOL directory, NSInteger page) {
    NSURL *url = WorkPreviewURL(href);
    if (!url) return Unavailable();
    NSString *path = url.path;
    struct stat info = {0};
    // Follow links for an explicit open. Exclude devices, pipes and sockets
    // before opening and re-check the descriptor before reading.
    if (stat(path.fileSystemRepresentation, &info) || !Readable(&info)) return Unavailable();
    int flags = O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY;
    int fd = open(path.fileSystemRepresentation, directory ? flags | O_DIRECTORY : flags);
    if (fd < 0) return Unavailable();
    NSDictionary *result = nil;
    NSData *bytes = nil;
    if (fstat(fd, &info) || !Readable(&info)) result = Unavailable();
    else if (S_ISDIR(info.st_mode)) result = ReadDirectory(fd);
    else if (info.st_size < 0 || info.st_size > CHONKYFISH_WORK_PREVIEW_BYTES)
        result = @{@"kind":@"quicklook"};
    else {
        NSFileHandle *file = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:NO];
        bytes = info.st_size ? [file readDataUpToLength:info.st_size error:NULL] : [NSData data];
        if (!bytes || bytes.length != (NSUInteger)info.st_size) result = Unavailable();
    }
    struct stat current;
    if (fstat(fd, &current) || !Readable(&current) || info.st_size != current.st_size ||
        info.st_ctimespec.tv_sec != current.st_ctimespec.tv_sec ||
        info.st_ctimespec.tv_nsec != current.st_ctimespec.tv_nsec) result = Unavailable();
    close(fd);
    return result ?: FilePreview(bytes, path.pathExtension.lowercaseString, page);
}
