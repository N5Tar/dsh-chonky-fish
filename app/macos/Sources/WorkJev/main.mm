#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <stdexcept>
#include <string>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

#include "llama.h"
#include "algorithms/JevChoice.hpp"

namespace {

constexpr int kContext = 2048;
constexpr int kThreads = 4;
constexpr size_t kLineLimit = 262144;
constexpr int kMaxSequences = 3;
constexpr const char *kModelFile = "turion-jev-0.8b-Q8_0.gguf";
constexpr off_t kModelBytes = 811841216;

bool gOffloaded = false;

void IgnoreLog(enum ggml_log_level, const char *, void *) {}

void LoadLog(enum ggml_log_level, const char *text, void *) {
    // b13531 reports actual layer placement after allocating the tensors.
    if (!gOffloaded && text &&
        std::strstr(text, "offloaded ") != nullptr &&
        std::strstr(text, " layers to GPU") != nullptr &&
        std::strstr(text, "offloaded 0/") == nullptr) {
        gOffloaded = true;
    }
}

double PeakMiB() {
    struct rusage usage {};
    if (getrusage(RUSAGE_SELF, &usage) != 0) return 0.0;
    // On macOS, ru_maxrss is reported in bytes.
    return std::round((static_cast<double>(usage.ru_maxrss) / 1048576.0) * 100.0) / 100.0;
}

void WriteJsonLine(id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object
                                                   options:NSJSONWritingWithoutEscapingSlashes
                                                     error:nil];
    if (!data) throw std::runtime_error("JSON serialization failed");
    if (data.length > 0 && std::fwrite(data.bytes, 1, data.length, stdout) != data.length) {
        throw std::runtime_error("stdout write failed");
    }
    if (std::fputc('\n', stdout) == EOF || std::fflush(stdout) != 0) {
        throw std::runtime_error("stdout flush failed");
    }
}

ggml_backend_dev_t FindGpuDevice() {
    ggml_backend_dev_t integrated = nullptr;
    const size_t count = ggml_backend_dev_count();
    for (size_t i = 0; i < count; i++) {
        ggml_backend_dev_t dev = ggml_backend_dev_get(i);
        if (!dev) continue;
        enum ggml_backend_dev_type type = ggml_backend_dev_type(dev);
        if (type == GGML_BACKEND_DEVICE_TYPE_GPU) return dev;
        if (type == GGML_BACKEND_DEVICE_TYPE_IGPU && !integrated) integrated = dev;
    }
    return integrated;
}

ggml_backend_dev_t FindCpuDevice() {
    return ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
}

NSString *DescribeDevice(ggml_backend_dev_t dev) {
    if (!dev) return nil;
    const char *desc = ggml_backend_dev_description(dev);
    if (!desc || !*desc) desc = ggml_backend_dev_name(dev);
    if (!desc || !*desc) return nil;
    return [NSString stringWithUTF8String:desc];
}

int RunProbe() {
    @autoreleasepool {
        // Query Metal directly so capability probing finishes in milliseconds
        // without triggering llama.cpp's upfront Metal shader compilation.
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        NSString *name = dev.name;
        if (!name.length) name = nil;
        WriteJsonLine(@{ @"device": name ?: NSNull.null });
        return 0;
    }
}

struct Request {
    id requestId;
    std::vector<llama_token> input;
    int choices = 0;
};

class JevWorker {
  public:
    JevWorker() : tokens_(kContext) {}
    ~JevWorker() { Close(); }

    NSString *device() const { return device_; }
    int capacity() const { return capacity_; }

    void Open(const std::string &modelDir, bool gpu) {
        if (modelDir.empty() || modelDir[0] != '/') {
            throw std::runtime_error("Model directory must be absolute");
        }
        struct stat dirStat {};
        if (lstat(modelDir.c_str(), &dirStat) != 0 || !S_ISDIR(dirStat.st_mode)) {
            throw std::runtime_error("Invalid model directory");
        }

        auto localFile = [&](const char *name) -> std::string {
            std::string full = modelDir + "/" + name;
            struct stat st {};
            if (lstat(full.c_str(), &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1) {
                throw std::runtime_error("Unsafe model file");
            }
            if (std::strcmp(name, kModelFile) == 0) {
                if (st.st_size != kModelBytes) throw std::runtime_error("Invalid GGUF size");
            } else if (st.st_size <= 0 || st.st_size > 65536) {
                throw std::runtime_error("Invalid config size");
            }
            return full;
        };

        auto readJson = [&](const char *name) -> NSDictionary * {
            std::string path = localFile(name);
            NSData *bytes = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:path.c_str()]];
            if (!bytes) throw std::runtime_error("Failed to read config");
            id parsed = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
            if (![parsed isKindOfClass:NSDictionary.class]) throw std::runtime_error("Invalid JSON config");
            return (NSDictionary *)parsed;
        };

        NSDictionary *prompt = readJson("prompt_config.json");
        if (![prompt[@"layout"] isEqual:@"v2"] ||
            ![prompt[@"repeat_max_chars"] isKindOfClass:NSNumber.class] ||
            [prompt[@"repeat_max_chars"] intValue] != 12000 ||
            ![prompt[@"max_slots"] isKindOfClass:NSNumber.class] ||
            [prompt[@"max_slots"] intValue] != 255) {
            throw std::runtime_error("Unsupported prompt_config.json");
        }

        NSDictionary *calibration = readJson("calibration.json");
        NSDictionary *temps = calibration[@"temperatures"];
        if (![temps isKindOfClass:NSDictionary.class] || ![temps[@"choice"] isKindOfClass:NSNumber.class]) {
            throw std::runtime_error("Invalid calibration.json");
        }
        temperature_ = [temps[@"choice"] doubleValue];
        if (!std::isfinite(temperature_) || temperature_ <= 0.0) {
            throw std::runtime_error("Invalid temperature");
        }

        NSDictionary *jev = readJson("turion_jev.json");
        NSArray *letterIds = jev[@"letter_token_ids"];
        if (![letterIds isKindOfClass:NSArray.class] || letterIds.count < 16) {
            throw std::runtime_error("Invalid turion_jev.json");
        }
        codes_.clear();
        codes_.reserve(16);
        for (NSUInteger i = 0; i < 16; i++) {
            if (![letterIds[i] isKindOfClass:NSNumber.class]) throw std::runtime_error("Invalid token id");
            int code = [letterIds[i] intValue];
            if (code != static_cast<int>(32 + i)) throw std::runtime_error("Unexpected letter token id");
            codes_.push_back(code);
        }

        std::string modelPath = localFile(kModelFile);

        llama_log_set(IgnoreLog, nullptr);
        llama_backend_init();
        initialized_ = true;

        struct llama_model_params params = llama_model_default_params();
        params.n_gpu_layers = gpu ? -1 : 0;
        params.use_extra_bufts = false;

        if (gpu) {
            ggml_backend_dev_t selected = FindGpuDevice();
            if (!selected) throw std::runtime_error("No Metal GPU device available");
            device_ = DescribeDevice(selected);
            if (!device_) throw std::runtime_error("Missing GPU description");
            devices_[0] = selected;
            devices_[1] = nullptr;
            params.devices = devices_;
            gOffloaded = false;
            llama_log_set(LoadLog, nullptr);
        } else {
            ggml_backend_dev_t cpu = FindCpuDevice();
            if (cpu) {
                devices_[0] = cpu;
                devices_[1] = nullptr;
                params.devices = devices_;
            }
        }

        model_ = llama_model_load_from_file(modelPath.c_str(), params);
        llama_log_set(IgnoreLog, nullptr);
        if (!model_ || (gpu && !gOffloaded)) {
            throw std::runtime_error("Model load or GPU offload failed");
        }

        capacity_ = gpu ? kMaxSequences : 1;
        struct llama_context_params ctxParams = llama_context_default_params();
        ctxParams.n_ctx = static_cast<uint32_t>(kContext * capacity_);
        ctxParams.n_batch = static_cast<uint32_t>(kContext * capacity_);
        ctxParams.n_ubatch = static_cast<uint32_t>(gpu ? 512 : 128);
        ctxParams.n_seq_max = static_cast<uint32_t>(capacity_);
        ctxParams.n_outputs_max = static_cast<uint32_t>(capacity_);
        ctxParams.n_outputs_max_per_seq = 1;
        ctxParams.n_threads = kThreads;
        ctxParams.n_threads_batch = kThreads;
        ctxParams.offload_kqv = gpu;
        ctxParams.op_offload = gpu;

        ctx_ = llama_init_from_model(model_, ctxParams);
        if (!ctx_) throw std::runtime_error("Failed to create llama context");

        vocab_ = llama_model_get_vocab(model_);
        memory_ = llama_get_memory(ctx_);
        if (!vocab_ || !memory_) throw std::runtime_error("Missing vocab or memory");

        for (size_t i = 0; i < codes_.size(); i++) {
            std::string letter(1, static_cast<char>('A' + i));
            if (Tokenize(letter) != 1 || tokens_[0] != codes_[i]) {
                throw std::runtime_error("Letter tokenization mismatch");
            }
        }

        std::vector<Request> probe;
        probe.reserve(static_cast<size_t>(capacity_));
        for (int i = 0; i < capacity_; i++) {
            std::vector<NSString *> opts = (i % 2 == 0)
                ? std::vector<NSString *>{ @"Blue", @"Red" }
                : std::vector<NSString *>{ @"Red", @"Blue" };
            probe.push_back(Encode(@(i), @"The color of this object is red.", @"What color is the object?", opts));
        }
        auto scores = Decode(probe);
        for (int i = 0; i < capacity_; i++) {
            if (!(scores[i][1 - (i % 2)] > 0.5)) {
                throw std::runtime_error("Self-test failed");
            }
        }
    }

    void Serve() {
        std::vector<char> line;
        const size_t maxLine = kLineLimit * static_cast<size_t>(capacity_) + 8;
        line.reserve(8192);
        char chunk[8192];
        while (true) {
            ssize_t n = read(STDIN_FILENO, chunk, sizeof(chunk));
            if (n < 0) {
                if (errno == EINTR) continue;
                throw std::runtime_error("stdin read error");
            }
            if (n == 0) break;
            for (ssize_t i = 0; i < n; i++) {
                if (chunk[i] == '\n') {
                    @autoreleasepool { Dispatch(line); }
                    line.clear();
                } else {
                    if (line.size() >= maxLine) throw std::runtime_error("Line too long");
                    line.push_back(chunk[i]);
                }
            }
        }
        if (!line.empty()) {
            @autoreleasepool { Dispatch(line); }
        }
    }

    void Close() {
        if (ctx_) { llama_free(ctx_); ctx_ = nullptr; }
        if (model_) { llama_model_free(model_); model_ = nullptr; }
        if (initialized_) { llama_backend_free(); initialized_ = false; }
        vocab_ = nullptr;
        memory_ = nullptr;
    }

  private:
    int Tokenize(const std::string &text) {
        return llama_tokenize(vocab_, text.data(), static_cast<int32_t>(text.size()),
                              tokens_.data(), kContext, false, true);
    }

    Request Encode(id requestId, NSString *state, NSString *question, const std::vector<NSString *> &labels) {
        int count = JevChoice::Encode(state, question, labels, kContext,
                                      [this](const std::string &s) { return Tokenize(s); });
        Request req;
        req.requestId = requestId;
        req.input.assign(tokens_.begin(), tokens_.begin() + count);
        req.choices = static_cast<int>(labels.size());
        return req;
    }

    std::vector<std::vector<double>> Decode(const std::vector<Request> &requests) {
        int total = 0;
        for (const auto &r : requests) total += static_cast<int>(r.input.size());
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        struct llama_batch batch = llama_batch_init(total, 0, 1);
        try {
            std::vector<int> ends(requests.size());
            int cursor = 0;
            for (size_t seq = 0; seq < requests.size(); seq++) {
                const auto &input = requests[seq].input;
                for (size_t p = 0; p < input.size(); p++, cursor++) {
                    batch.token[cursor] = input[p];
                    batch.pos[cursor] = static_cast<llama_pos>(p);
                    batch.n_seq_id[cursor] = 1;
                    batch.seq_id[cursor][0] = static_cast<llama_seq_id>(seq);
                    batch.logits[cursor] = (p + 1 == input.size()) ? 1 : 0;
                }
                ends[seq] = cursor - 1;
            }
            batch.n_tokens = cursor;
            llama_memory_clear(memory_, true);
            if (llama_decode(ctx_, batch) != 0) throw std::runtime_error("llama_decode failed");

            std::vector<std::vector<double>> results;
            results.reserve(requests.size());
            for (size_t i = 0; i < requests.size(); i++) {
                const float *logitsPtr = llama_get_logits_ith(ctx_, ends[i]);
                if (!logitsPtr) throw std::runtime_error("Missing logits");
                std::vector<double> logits(static_cast<size_t>(requests[i].choices));
                for (int c = 0; c < requests[i].choices; c++) {
                    logits[c] = static_cast<double>(logitsPtr[codes_[c]]);
                }
                results.push_back(JevChoice::Probabilities(logits, temperature_));
            }
            llama_batch_free(batch);
            return results;
        } catch (...) {
            llama_batch_free(batch);
            throw;
        }
#pragma clang diagnostic pop
    }

    bool ParseOne(id item, Request &out) {
        id reqId = NSNull.null;
        try {
            if (![item isKindOfClass:NSDictionary.class]) throw std::runtime_error("Expected object");
            NSDictionary *dict = (NSDictionary *)item;
            id key = dict[@"id"];
            if ([key isKindOfClass:NSString.class]) {
                reqId = key;
            } else if ([key isKindOfClass:NSNumber.class] &&
                       key != (__bridge id)kCFBooleanTrue && key != (__bridge id)kCFBooleanFalse) {
                reqId = key;
            } else {
                throw std::runtime_error("Invalid id");
            }
            id stateObj = dict[@"state"];
            NSString *stateText = nil;
            if ([stateObj isKindOfClass:NSString.class]) {
                stateText = (NSString *)stateObj;
            } else if ([stateObj isKindOfClass:NSDictionary.class] || [stateObj isKindOfClass:NSArray.class]) {
                NSData *serialized = [NSJSONSerialization dataWithJSONObject:stateObj
                                                                     options:NSJSONWritingWithoutEscapingSlashes
                                                                       error:nil];
                if (!serialized) throw std::runtime_error("State serialization failed");
                stateText = [[NSString alloc] initWithData:serialized encoding:NSUTF8StringEncoding];
            } else {
                throw std::runtime_error("Invalid state");
            }
            id questionObj = dict[@"question"];
            if (![questionObj isKindOfClass:NSString.class]) throw std::runtime_error("Invalid question");
            id optionsObj = dict[@"options"];
            if (![optionsObj isKindOfClass:NSArray.class]) throw std::runtime_error("Invalid options");
            NSArray *optionsArr = (NSArray *)optionsObj;
            if (optionsArr.count < 2 || optionsArr.count > 16) throw std::runtime_error("Option count out of range");
            std::vector<NSString *> labels;
            labels.reserve(optionsArr.count);
            for (id opt in optionsArr) {
                if (![opt isKindOfClass:NSString.class]) throw std::runtime_error("Non-string option");
                labels.push_back((NSString *)opt);
            }
            out = Encode(reqId, stateText, (NSString *)questionObj, labels);
            return true;
        } catch (...) {
            WriteJsonLine(@{ @"id": reqId, @"ok": @NO, @"error": @"Invalid input" });
            return false;
        }
    }

    void Dispatch(const std::vector<char> &line) {
        size_t offset = 0;
        if (line.size() >= 3 &&
            static_cast<unsigned char>(line[0]) == 0xEF &&
            static_cast<unsigned char>(line[1]) == 0xBB &&
            static_cast<unsigned char>(line[2]) == 0xBF) {
            offset = 3;
        }
        NSData *data = [NSData dataWithBytesNoCopy:const_cast<char *>(line.data() + offset)
                                            length:line.size() - offset
                                      freeWhenDone:NO];
        NSError *error = nil;
        id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:&error];
        if (error || !root) throw std::runtime_error("Malformed JSON");
        NSArray *items = [root isKindOfClass:NSArray.class] ? (NSArray *)root : @[ root ];
        if (items.count < 1 || static_cast<int>(items.count) > capacity_) {
            throw std::runtime_error("Batch size out of range");
        }
        auto start = std::chrono::steady_clock::now();
        std::vector<Request> requests;
        requests.reserve(items.count);
        for (id item in items) {
            Request req;
            if (ParseOne(item, req)) requests.push_back(std::move(req));
        }
        if (requests.empty()) return;
        auto scores = Decode(requests);
        auto elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
        double ms = std::round(elapsed * 100.0) / 100.0;
        long long batch = ++batchId_;
        int totalTokens = 0;
        for (const auto &r : requests) totalTokens += static_cast<int>(r.input.size());
        double peak = PeakMiB();
        for (size_t i = 0; i < requests.size(); i++) {
            const auto &probs = scores[i];
            int bestIndex = 0;
            double bestVal = probs[0];
            NSMutableArray<NSNumber *> *probArray = [NSMutableArray arrayWithCapacity:probs.size()];
            for (size_t j = 0; j < probs.size(); j++) {
                [probArray addObject:@(probs[j])];
                if (probs[j] > bestVal) {
                    bestVal = probs[j];
                    bestIndex = static_cast<int>(j);
                }
            }
            WriteJsonLine(@{
                @"id": requests[i].requestId,
                @"ok": @YES,
                @"index": @(bestIndex),
                @"probabilities": probArray,
                @"ms": @(ms),
                @"batch": @(batch),
                @"sequences": @(static_cast<int>(scores.size())),
                @"sequence": @(static_cast<int>(i)),
                @"totalTokens": @(totalTokens),
                @"tokens": @(static_cast<int>(requests[i].input.size())),
                @"peak_mib": @(peak),
            });
        }
    }

    long long batchId_ = 0;
    int capacity_ = 1;
    double temperature_ = 1.0;
    bool initialized_ = false;
    NSString *device_ = nil;
    ggml_backend_dev_t devices_[2] = { nullptr, nullptr };
    std::vector<int> codes_;
    std::vector<llama_token> tokens_;
    struct llama_model *model_ = nullptr;
    struct llama_context *ctx_ = nullptr;
    const struct llama_vocab *vocab_ = nullptr;
    llama_memory_t memory_ = nullptr;
};

int RunWorker(const std::string &modelDir, bool gpu) {
    @autoreleasepool {
        try {
            JevWorker worker;
            try {
                worker.Open(modelDir, gpu);
            } catch (...) {
                WriteJsonLine(@{ @"ready": @NO, @"error": @"Local model self-test failed" });
                return 1;
            }
            WriteJsonLine(@{
                @"ready": @YES,
                @"device": worker.device() ?: NSNull.null,
                @"capacity": @(worker.capacity()),
                @"peak_mib": @(PeakMiB()),
            });
            worker.Serve();
            return 0;
        } catch (...) {
            return 1;
        }
    }
}

} // namespace

int main(int argc, const char *argv[]) {
    if (argc == 2 && std::strcmp(argv[1], "--jev-probe") == 0) {
        return RunProbe();
    }
    if ((argc == 3 || argc == 4) && std::strcmp(argv[1], "--jev-worker") == 0) {
        bool gpu = false;
        if (argc == 4) {
            if (std::strcmp(argv[3], "gpu") != 0) return 1;
            gpu = true;
        }
        return RunWorker(argv[2], gpu);
    }
    return 1;
}
