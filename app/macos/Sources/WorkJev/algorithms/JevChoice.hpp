#pragma once

#import <Foundation/Foundation.h>
#include <algorithm>
#include <cmath>
#include <functional>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <vector>

// Protocol v2 for turion-ai/turion-jev-0.8b-GGUF at 1b4588254a215d6c2edc8fe33784615ed38cfcf9.
// The model is trained to score a single token per action, without generating a reply.
namespace JevChoice {

inline std::vector<uint32_t> ToRunes(NSString *value) {
    NSData *data = [value dataUsingEncoding:NSUTF32LittleEndianStringEncoding];
    if (!data) throw std::runtime_error("Invalid UTF-8");
    const size_t count = data.length / sizeof(uint32_t);
    std::vector<uint32_t> runes(count);
    if (count > 0) memcpy(runes.data(), data.bytes, count * sizeof(uint32_t));
    return runes;
}

inline NSString *FromRunes(const uint32_t *runes, size_t count) {
    if (count == 0) return @"";
    NSString *result = [[NSString alloc] initWithBytes:runes
                                                length:count * sizeof(uint32_t)
                                              encoding:NSUTF32LittleEndianStringEncoding];
    if (!result) throw std::runtime_error("Invalid runes");
    return result;
}

inline NSString *Clean(NSString *value) {
    if (!value) throw std::runtime_error("Missing string");
    if ([value rangeOfString:@"\0" options:NSLiteralSearch].location != NSNotFound) {
        throw std::runtime_error("NUL character in input");
    }
    NSArray<NSString *> *parts = [value componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    NSMutableArray<NSString *> *nonEmpty = [NSMutableArray arrayWithCapacity:parts.count];
    for (NSString *part in parts) {
        if (part.length > 0) [nonEmpty addObject:part];
    }
    NSString *joined = [nonEmpty componentsJoinedByString:@" "];
    joined = [joined stringByReplacingOccurrencesOfString:@"<|" withString:@"< |"];
    joined = [joined stringByReplacingOccurrencesOfString:@"<think>" withString:@"< think>"];
    joined = [joined stringByReplacingOccurrencesOfString:@"</think>" withString:@"< /think>"];
    return joined;
}

inline std::string Render(NSString *state, NSString *question, NSString *options, char endCode) {
    NSString *system = @"You are a decision engine. Read the state, then answer the question by choosing "
                       @"exactly one option. Reply with the option code only.";
    NSString *request = [NSString stringWithFormat:
        @"Questions about this state:\n- %@\n\nState:\n%@\n\n"
        @"Question:\n%@\nChoose the single best option.\n\nOptions:\n%@\n\n"
        @"Answer with the code of one option (A to %c).",
        question, state, question, options, endCode];
    if (ToRunes(request).size() <= 12000) {
        request = [NSString stringWithFormat:@"%@\n\nThe same request again:\n\n%@", request, request];
    }
    NSString *prompt = [NSString stringWithFormat:
        @"<|im_start|>system\n%@<|im_end|>\n<|im_start|>user\n%@<|im_end|>\n"
        @"<|im_start|>assistant\n<think>\n\n</think>\n\n",
        system, request];
    const char *utf8 = prompt.UTF8String;
    if (!utf8) throw std::runtime_error("UTF-8 encoding failed");
    return std::string(utf8);
}

inline int Encode(NSString *stateInput,
                  NSString *questionInput,
                  const std::vector<NSString *> &labels,
                  int context,
                  const std::function<int(const std::string &)> &tokenize) {
    NSString *state = Clean(stateInput);
    if (state.length == 0) state = @"(empty)";
    NSString *question = Clean(questionInput);
    if (labels.size() < 2 || labels.size() > 16 || question.length == 0) {
        throw std::runtime_error("Invalid options or question");
    }
    std::vector<NSString *> choices;
    choices.reserve(labels.size());
    std::unordered_set<std::string> seen;
    NSMutableArray<NSString *> *formatted = [NSMutableArray arrayWithCapacity:labels.size()];
    for (size_t i = 0; i < labels.size(); i++) {
        NSString *cleaned = Clean(labels[i]);
        if (cleaned.length == 0) throw std::runtime_error("Empty option");
        std::string key(cleaned.UTF8String ? cleaned.UTF8String : "");
        if (!seen.insert(key).second) throw std::runtime_error("Duplicate option");
        choices.push_back(cleaned);
        [formatted addObject:[NSString stringWithFormat:@"%c) %@", (char)('A' + i), cleaned]];
    }
    NSString *options = [formatted componentsJoinedByString:@"\n"];
    const char endCode = (char)('A' + labels.size() - 1);
    for (int attempt = 0; attempt < 20; attempt++) {
        int n = tokenize(Render(state, question, options, endCode));
        if (n > 0 && n <= context) return n;
        // If the page is too long retain its beginning and end, never truncate actions.
        auto runes = ToRunes(state);
        if (n == 0 || runes.size() <= 20) break;
        double ratio = std::min(0.8, static_cast<double>(context) / std::abs(static_cast<double>(n)));
        size_t size = std::max<size_t>(8, static_cast<size_t>(static_cast<double>(runes.size()) * ratio));
        size_t head = std::min(runes.size(), (size * 2) / 3);
        size_t tail = std::min(runes.size() - head, size / 3);
        NSString *prefix = FromRunes(runes.data(), head);
        NSString *suffix = FromRunes(runes.data() + (runes.size() - tail), tail);
        state = [NSString stringWithFormat:@"%@ \u2026 %@", prefix, suffix];
    }
    throw std::runtime_error("Prompt exceeded context");
}

inline std::vector<double> Probabilities(const std::vector<double> &logits, double temperature) {
    if (logits.empty() || !std::isfinite(temperature) || temperature <= 0.0) {
        throw std::runtime_error("Invalid softmax parameters");
    }
    for (double x : logits) {
        if (!std::isfinite(x)) throw std::runtime_error("Non-finite logit");
    }
    double maxLogit = *std::max_element(logits.begin(), logits.end());
    double top = maxLogit / temperature;
    std::vector<double> values(logits.size());
    double total = 0.0;
    for (size_t i = 0; i < logits.size(); i++) {
        values[i] = std::exp(logits[i] / temperature - top);
        total += values[i];
    }
    if (!std::isfinite(total) || total <= 0.0) throw std::runtime_error("Softmax underflow");
    for (double &v : values) v /= total;
    return values;
}

} // namespace JevChoice
