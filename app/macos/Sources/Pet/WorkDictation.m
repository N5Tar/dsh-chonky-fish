#import "WorkDictation.h"
#import "PetBuildConfig.h"
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <Accelerate/Accelerate.h>

@implementation WorkDictation {
    __weak WKWebView *_web;
    NSString *_token;
    SFSpeechRecognizer *_recognizer;
    SFSpeechAudioBufferRecognitionRequest *_request;
    SFSpeechRecognitionTask *_task;
    AVAudioEngine *_engine;
    BOOL _tapped;
}

- (void)emit:(NSString *)phase text:(NSString *)text {
    if (!_token) return;
    [_web callAsyncJavaScript:@"window.workSpeechEvent?.(event)" arguments:@{@"event":@{
        @"id":_token, @"phase":phase, @"text":text ?: @""}}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}

- (void)endAudio {
    if (_tapped) {
        [_engine.inputNode removeTapOnBus:0];
        _tapped = NO;
    }
    [_engine stop];
    _engine = nil;
    [_request endAudio];
    _request = nil;
}

- (void)cancel {
    [self emit:@"cancelled" text:nil];
    _token = nil;
    [self endAudio];
    [_task cancel];
    _task = nil;
    _recognizer = nil;
}

- (void)finish:(NSString *)text error:(NSString *)error {
    [self emit:error ? @"error" : @"final" text:error ?: text];
    _token = nil;
    [self cancel];
}

- (void)stop {
    if (!_engine) return;
    [self endAudio];
    [self emit:@"transcribing" text:nil];
    NSString *token = _token;
    __weak WorkDictation *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_WORK_FINAL_SECONDS * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        WorkDictation *owner = weakSelf;
        if (owner && owner->_token == token) [owner finish:nil error:@"等待语音转写超时，请重试。"];
    });
}

- (void)listen:(NSString *)token {
    if (_token != token) return;
    if (!_web.window || _web.window.contentView != _web || !_web.window.visible) { [self cancel]; return; }
    _recognizer = [[SFSpeechRecognizer alloc] initWithLocale:NSLocale.currentLocale];
    if (!_recognizer.available) { [self finish:nil error:@"当前语言的语音识别服务不可用。"]; return; }
    _recognizer.queue = NSOperationQueue.mainQueue;
    _request = [SFSpeechAudioBufferRecognitionRequest new];
    _request.shouldReportPartialResults = YES;
    _request.requiresOnDeviceRecognition = _recognizer.supportsOnDeviceRecognition;
    _request.addsPunctuation = YES;
    _engine = [AVAudioEngine new];
    AVAudioInputNode *input = _engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (!format.channelCount || !format.sampleRate) { [self finish:nil error:@"没有可用的麦克风。"]; return; }
    __weak WorkDictation *weakSelf = self;
    _task = [_recognizer recognitionTaskWithRequest:_request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        WorkDictation *owner = weakSelf;
        if (!owner || owner->_token != token) return;
        NSString *text = result.bestTranscription.formattedString;
        if (result.final && text.length) [owner finish:text error:nil];
        else if (error || result.final) [owner finish:nil error:@"未能识别语音，请检查麦克风或网络后重试。"];
        else if (text.length) [owner emit:@"partial" text:text];
    }];
    SFSpeechAudioBufferRecognitionRequest *request = _request;
    @try {
        [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *time) {
            [request appendAudioPCMBuffer:buffer];
            if (!buffer.floatChannelData || !buffer.frameLength) return;
            float rms;
            vDSP_rmsqv(buffer.floatChannelData[0], buffer.stride, &rms, buffer.frameLength);
            dispatch_async(dispatch_get_main_queue(), ^{
                WorkDictation *owner = weakSelf;
                if (!owner || owner->_token != token || !owner->_tapped) return;
                if (owner->_web.window.contentView != owner->_web) { [owner cancel]; return; }
                [owner->_web callAsyncJavaScript:@"window.workSpeechEvent?.(event)"
                    arguments:@{@"event":@{@"id":token, @"phase":@"level", @"level":@(rms)}}
                    inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
            });
        }];
        _tapped = YES;
        [_engine prepare];
        if (![_engine startAndReturnError:nil]) { [self finish:nil error:@"无法启动麦克风。"]; return; }
    } @catch (NSException *exception) {
        [self finish:nil error:@"麦克风设备已变更，请重试。"]; return;
    }
    [self emit:@"recording" text:nil];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_WORK_RECORD_SECONDS * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        WorkDictation *owner = weakSelf;
        if (owner && owner->_token == token) [owner stop];
    });
}

- (void)handle:(NSDictionary *)body web:(WKWebView *)web reply:(void (^)(id, NSString *))reply {
    NSString *token = body[@"id"], *action = body[@"action"];
    if (![token isKindOfClass:NSString.class] || !token.length) { reply(nil, @"语音请求无效。"); return; }
    if ([action isEqual:@"start"] && !_token) {
        _web = web;
        _token = token;
        [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self->_token != token) return;
                if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                    [self finish:nil error:@"请在系统设置的「隐私与安全性 → 语音识别」中允许大肥鱼使用语音识别。"];
                    return;
                }
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (self->_token != token) return;
                        if (granted) [self listen:token];
                        else [self finish:nil error:@"请在系统设置的「隐私与安全性 → 麦克风」中允许大肥鱼使用麦克风。"];
                    });
                }];
            });
        }];
    } else if ([token isEqual:_token] && [action isEqual:@"stop"]) [self stop];
    else if ([token isEqual:_token] && [action isEqual:@"cancel"]) [self cancel];
    else { reply(nil, @"语音输入已结束。"); return; }
    reply(@YES, nil);
}
@end
