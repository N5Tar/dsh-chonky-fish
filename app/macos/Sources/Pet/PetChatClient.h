#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@class PetChatClient;

@protocol PetChatClientDelegate <NSObject>
- (void)petChatClient:(PetChatClient *)client didReceiveSnapshot:(NSDictionary *)snapshot;
- (void)petChatClient:(PetChatClient *)client didFailToSend:(NSString *)message;
@end

@interface PetChatClient : NSObject
@property (nonatomic, weak, nullable) id<PetChatClientDelegate> delegate;
- (void)start;
- (void)stop;
- (void)sendText:(NSString *)text;
- (void)stopGeneration;
@end

NS_ASSUME_NONNULL_END
