using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace ChonkyFish;

// A dedicated, non-interactive worker. The host verifies the pinned model revision
// before starting this process and owns its stdin for the duration of the task.
internal sealed class JevWorker : IDisposable
{
    private const int Context = 2048, Threads = 4, LineLimit = 262144;
    private const string ModelFile = "turion-jev-0.8b-Q8_0.gguf";
    private const int MaxSequences = 3;
    private long batchId;
    private int capacity;
    private readonly int[] tokens = new int[Context];
    private nint model, ctx, vocabulary, memory, devices;
    private int[] codes = [];
    private double temperature;
    private bool initialized;
    private static readonly JsonSerializerOptions Compact = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private static readonly Dictionary<string, string> Libraries = new()
    {
        ["ggml-base.dll"] = "0b8f48628054c3b535e2333163f65dcf0f3695a63f04230617d7deffbb46c85d",
        ["ggml-cpu-alderlake.dll"] = "2c2abdb9f7d461ebee0b72cfcf0f7e4003209131ed102192f141ff4f964d3cc1",
        ["ggml-cpu-cannonlake.dll"] = "77acecb225bd5d56bce911656c4c193c610c1f53a21099137a7128fcdecf0795",
        ["ggml-cpu-cascadelake.dll"] = "d904dc4daa9630b6fa01ba86e8eab3835538e1959f82b15ad22b9b93e5a33190",
        ["ggml-cpu-cooperlake.dll"] = "f6e7345925bb1f715011b3eebef52cdb59298db21ff27e8bdb3b154641794abd",
        ["ggml-cpu-haswell.dll"] = "d9301dd094c5d4050cc4bc6cbf72e7c9f3162d0a6c56b4e8cca8065c1ee4ffd2",
        ["ggml-cpu-icelake.dll"] = "de6bec6d30f5214175ad25d1e96082469044a27f433addc2bfbac06b866021cc",
        ["ggml-cpu-ivybridge.dll"] = "76b373a54a191e9a6d27df9f25ff11f7b3bedc2fadfb15260b38dcbdb79b5c0a",
        ["ggml-cpu-piledriver.dll"] = "85a27a625cdb33275107a436b71121789384e6b7cd0e8aaa260f79fd02eabeae",
        ["ggml-cpu-sandybridge.dll"] = "83e616f6115f67a9a06d53d72871f8ecd3bbe06cb6659fef168a8d4cbfb9ca3e",
        ["ggml-cpu-sapphirerapids.dll"] = "ab51d3d90757d24ff8118bb4c02d9a99db826abf23bb362e55a2fc5a75b7c9bd",
        ["ggml-cpu-skylakex.dll"] = "bffec8fc897e113c6fa14e1f90e5fd7bcd57b701ea10c80f81bdd036ff6e6fdb",
        ["ggml-cpu-sse42.dll"] = "9f1fe83298154a929d588eaf3cc44662ab0812fdbdfc63ce3b0a1b38808b55ac",
        ["ggml-cpu-x64.dll"] = "384d294c8671a79a81246d12deac7a3ef72887e4c51c18c8c97a7e740411e29a",
        ["ggml-cpu-zen4.dll"] = "2bc60b540662d47834f5f4acc1babca0a9002a0c9a3bc123ecf928c64538b121",
        ["ggml.dll"] = "6958643bea91a3809cd47d732f2237f94e74d4e57092864f0de6bce6444bed1b",
        ["libomp.dll"] = "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40",
        ["llama.dll"] = "7fbeab8d6e9d43deebb51bdc1d3122ceb417120404a0bfbf408a6f4e57ab6a63",
    };

    // Win64 by-value ABI, llama.cpp b13531. Leave all unlisted fields at the
    // library defaults. Changes to this layout require a new set of DLL hashes.
    [StructLayout(LayoutKind.Explicit, Size = 80)]
    private struct ModelParams
    {
        [FieldOffset(0)] public nint Devices;
        [FieldOffset(16)] public int GpuLayers;
        [FieldOffset(74)] public byte ExtraBuffers;
    }

    [StructLayout(LayoutKind.Explicit, Size = 176)]
    private struct ContextParams
    {
        [FieldOffset(0)] public int Size;
        [FieldOffset(4)] public int Batch;
        [FieldOffset(8)] public int MicroBatch;
        [FieldOffset(12)] public int Sequences;
        [FieldOffset(20)] public int Outputs;
        [FieldOffset(24)] public int OutputsPerSequence;
        [FieldOffset(28)] public int Threads;
        [FieldOffset(32)] public int BatchThreads;
        [FieldOffset(145)] public byte OffloadKqv;
        [FieldOffset(147)] public byte OffloadOps;
    }

    [StructLayout(LayoutKind.Explicit, Size = 56)]
    private struct Batch
    {
        [FieldOffset(0)] public int Count;
        [FieldOffset(8)] public nint Tokens;
        [FieldOffset(24)] public nint Positions;
        [FieldOffset(32)] public nint SequenceCounts;
        [FieldOffset(40)] public nint SequenceIds;
        [FieldOffset(48)] public nint Logits;
    }

    private const string Engine = "FishJev.Local.Llama", Backend = "FishJev.Local.Ggml";
    private delegate int ScoreCpu();
    private delegate void LogSink(int level, nint message, nint user);
    private const string Base = "FishJev.Local.Base", Vulkan = "ggml-vulkan.dll";
    private const string VulkanHash = "b432655b7a003de4eb1960b8e3a9db69410252a651f39c318aff6fa6b1fb0cb7";
    private string? device;
    private static bool offloaded;
    private static readonly LogSink LoadLog = (_, message, _) =>
    {
        // b13531 reports actual layer placement after allocating the tensors.
        if (!offloaded && Marshal.PtrToStringUTF8(message) is string line &&
            line.Contains("offloaded ", StringComparison.Ordinal) && line.Contains(" layers to GPU", StringComparison.Ordinal) &&
            !line.Contains("offloaded 0/", StringComparison.Ordinal)) offloaded = true;
    };
    private static readonly LogSink IgnoreLog = (_, _, _) => { };

    [DllImport(Backend)] private static extern nuint ggml_backend_dev_count();
    [DllImport(Backend)] private static extern nint ggml_backend_dev_get(nuint index);
    [DllImport(Base)] private static extern int ggml_backend_dev_type(nint device);
    [DllImport(Base)] private static extern nint ggml_backend_dev_description(nint device);
    [DllImport(Backend)] private static extern nint ggml_backend_load([MarshalAs(UnmanagedType.LPUTF8Str)] string file);
    [DllImport(Engine)] private static extern void llama_log_set(LogSink callback, nint user);
    [DllImport(Engine)] private static extern void llama_backend_init();
    [DllImport(Engine)] private static extern ModelParams llama_model_default_params();
    [DllImport(Engine)] private static extern ContextParams llama_context_default_params();
    [DllImport(Engine)] private static extern nint llama_model_load_from_file(
        [MarshalAs(UnmanagedType.LPUTF8Str)] string file, ModelParams settings);
    [DllImport(Engine)] private static extern nint llama_init_from_model(nint model, ContextParams settings);
    [DllImport(Engine)] private static extern nint llama_model_get_vocab(nint model);
    [DllImport(Engine)] private static extern nint llama_get_memory(nint context);
    [DllImport(Engine)] private static extern int llama_tokenize(nint vocabulary, byte[] text, int bytes,
        [Out] int[] result, int capacity, byte addSpecial, byte parseSpecial);
    [DllImport(Engine)] private static extern void llama_memory_clear(nint memory, byte data);
    [DllImport(Engine)] private static extern Batch llama_batch_init(int size, int embeddings, int sequences);
    [DllImport(Engine)] private static extern void llama_batch_free(Batch batch);
    [DllImport(Engine)] private static extern int llama_decode(nint context, Batch batch);
    [DllImport(Engine)] private static extern nint llama_get_logits_ith(nint context, int index);
    [DllImport(Engine)] private static extern void llama_free(nint context);
    [DllImport(Engine)] private static extern void llama_model_free(nint model);
    [DllImport(Engine)] private static extern void llama_backend_free();

    private static nint LoadBackend(bool gpu)
    {
        if (RuntimeInformation.ProcessArchitecture != Architecture.X64) throw new PlatformNotSupportedException();
        Environment.SetEnvironmentVariable("OMP_NUM_THREADS", Threads.ToString());
        var root = Path.Join(AppContext.BaseDirectory, "resources", "jev-cpu");
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0 ||
            Directory.EnumerateFiles(root, "*.dll").Any(p => Path.GetFileName(p) != Vulkan && !Libraries.ContainsKey(Path.GetFileName(p))))
            throw new InvalidDataException();
        var files = new List<FileStream>();
        try
        {
            // Keep read handles open until Windows maps the verified binaries.
            var required = gpu ? Libraries.Append(new KeyValuePair<string,string>(Vulkan,VulkanHash)) : Libraries;
            foreach (var (name, hash) in required)
            {
                var path = Path.Join(root, name);
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
                var stream = File.OpenRead(path);
                files.Add(stream);
                if (!SHA256.HashData(stream).AsSpan().SequenceEqual(Convert.FromHexString(hash)))
                    throw new InvalidDataException();
            }
            // Only load verified backends, never scan PATH for plugins.
            nint Load(string file) => NativeLibrary.Load(Path.Join(root, file), typeof(JevWorker).Assembly,
                DllImportSearchPath.UseDllDirectoryForDependencies | DllImportSearchPath.System32);
            Load("libomp.dll");
            nint core = Load("ggml-base.dll");
            nint ggml = Load("ggml.dll"), llama = Load("llama.dll");
            NativeLibrary.SetDllImportResolver(typeof(JevWorker).Assembly,
                (name, _, _) => name == Engine ? llama : name == Backend ? ggml : name == Base ? core : 0);
            llama_log_set(IgnoreLog, 0);
            int best = -1;
            string? selected = null;
            foreach (var name in Libraries.Keys.Where(n => n.StartsWith("ggml-cpu-", StringComparison.Ordinal)))
            {
                nint handle = Load(name);
                try
                {
                    int score = Marshal.GetDelegateForFunctionPointer<ScoreCpu>(
                        NativeLibrary.GetExport(handle, "ggml_backend_score"))();
                    if (score > best) (selected, best) = (name, score);
                }
                finally { NativeLibrary.Free(handle); }
            }
            if (selected == null || best <= 0 || ggml_backend_load(Path.Join(root, selected)) == 0)
                throw new InvalidDataException();
            if (!gpu) return 0;
            NativeLibrary.Load(Path.Join(Environment.SystemDirectory, "vulkan-1.dll"));
            Load(Vulkan);
            if (ggml_backend_load(Path.Join(root, Vulkan)) == 0) throw new InvalidDataException();
            nint integrated = 0;
            for (nuint i = 0; i < ggml_backend_dev_count(); i++)
            {
                var candidate = ggml_backend_dev_get(i);
                switch (ggml_backend_dev_type(candidate))
                {
                    case 1: return candidate; // GGML_BACKEND_DEVICE_TYPE_GPU
                    case 2: integrated = candidate; break;
                }
            }
            return integrated != 0 ? integrated : throw new InvalidDataException();
        }
        finally { foreach (var file in files) file.Dispose(); }
    }

    private static string Describe(nint gpu) =>
        Marshal.PtrToStringUTF8(ggml_backend_dev_description(gpu)) ?? throw new InvalidDataException();

    public static int Probe()
    {
        string? device = null;
        try { device = Describe(LoadBackend(true)); }
        catch (Exception) { /* Missing or incompatible driver. CPU remains available. */ }
        using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        output.WriteLine(JsonSerializer.Serialize(new { device }));
        return 0;
    }

    private void Open(string modelDir, bool gpu)
    {
        if (!Path.IsPathFullyQualified(modelDir) || modelDir.StartsWith(@"\\", StringComparison.Ordinal)
            || modelDir.StartsWith("//", StringComparison.Ordinal)) throw new InvalidDataException();
        var root = Path.GetFullPath(modelDir);
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        string Local(string name)
        {
            var file = new FileInfo(Path.Join(root, name));
            if (!file.Exists || (file.Attributes & FileAttributes.ReparsePoint) != 0 ||
                (name == ModelFile ? file.Length != 811841216 : file.Length > 65536)) throw new InvalidDataException();
            return file.FullName;
        }
        JsonElement Config(string name) => JsonSerializer.Deserialize<JsonElement>(File.ReadAllBytes(Local(name)));
        var prompt = Config("prompt_config.json");
        if (prompt.GetProperty("layout").GetString() != "v2" ||
            prompt.GetProperty("repeat_max_chars").GetInt32() != 12000 ||
            prompt.GetProperty("max_slots").GetInt32() != 255) throw new InvalidDataException();
        temperature = Config("calibration.json").GetProperty("temperatures").GetProperty("choice").GetDouble();
        codes = Config("turion_jev.json").GetProperty("letter_token_ids").EnumerateArray()
            .Take(16).Select(v => v.GetInt32()).ToArray();
        if (!codes.SequenceEqual(Enumerable.Range(32, 16)) || !double.IsFinite(temperature) || temperature <= 0)
            throw new InvalidDataException();

        var path = Local(ModelFile);
        var selected = LoadBackend(gpu);
        llama_backend_init();
        initialized = true;
        var parameters = llama_model_default_params();
        parameters.GpuLayers = gpu ? -1 : 0;
        parameters.ExtraBuffers = 0;
        if (gpu)
        {
            device = Describe(selected);
            parameters.Devices = devices = Marshal.AllocHGlobal(2 * IntPtr.Size);
            Marshal.WriteIntPtr(parameters.Devices, selected);
            Marshal.WriteIntPtr(parameters.Devices, IntPtr.Size, 0);
            llama_log_set(LoadLog, 0);
        }
        try { model = llama_model_load_from_file(path, parameters); }
        finally { llama_log_set(IgnoreLog, 0); }
        if (model == 0 || (gpu && !offloaded)) throw new InvalidDataException();
        var options = llama_context_default_params();
        capacity = gpu ? MaxSequences : 1;
        options.Size = options.Batch = Context * capacity;
        options.Sequences = options.Outputs = capacity;
        options.OutputsPerSequence = 1;
        options.MicroBatch = gpu ? 512 : 128;
        options.Threads = options.BatchThreads = Threads;
        options.OffloadOps = options.OffloadKqv = (byte)(gpu ? 1 : 0);
        ctx = llama_init_from_model(model, options);
        if (ctx == 0) throw new InvalidDataException();
        vocabulary = llama_model_get_vocab(model);
        memory = llama_get_memory(ctx);
        if (vocabulary == 0 || memory == 0) throw new InvalidDataException();
        for (int i = 0; i < codes.Length; i++)
            if (Tokenize(((char)('A' + i)).ToString()) != 1 || tokens[0] != codes[i])
                throw new InvalidDataException();

        var probe = Enumerable.Range(0, capacity).Select(i => Encode(i, "The color of this object is red.",
            "What color is the object?", i % 2 == 0 ? ["Blue", "Red"] : ["Red", "Blue"])).ToArray();
        var scores = Decode(probe);
        for (int i = 0; i < capacity; i++)
            if (!(scores[i][1 - i % 2] > 0.5)) throw new InvalidDataException();
    }

    private int Tokenize(string text)
    {
        byte[] utf8 = Encoding.UTF8.GetBytes(text);
        return llama_tokenize(vocabulary, utf8, utf8.Length, tokens, Context, 0, 1);
    }

    private sealed record Request(object Id, int[] Input, int Choices);

    private Request Encode(object id, string state, string question, string[] labels)
    {
        int count = JevChoice.Encode(state, question, labels, Context, Tokenize);
        return new Request(id, tokens[..count], labels.Length);
    }

    // One decode per batch, with an independent sequence, zero-based positions
    // and exactly one requested logit row per decision. No cross-request KV.
    private double[][] Decode(IReadOnlyList<Request> requests)
    {
        var batch = llama_batch_init(requests.Sum(r => r.Input.Length), 0, 1);
        try
        {
            var ends = new int[requests.Count];
            int cursor = 0;
            for (int seq = 0; seq < requests.Count; seq++)
            {
                var input = requests[seq].Input;
                Marshal.Copy(input, 0, batch.Tokens + cursor * sizeof(int), input.Length);
                for (int p = 0; p < input.Length; p++, cursor++)
                {
                    Marshal.WriteInt32(batch.Positions, cursor * sizeof(int), p);
                    Marshal.WriteInt32(batch.SequenceCounts, cursor * sizeof(int), 1);
                    Marshal.WriteInt32(Marshal.ReadIntPtr(batch.SequenceIds, cursor * IntPtr.Size), seq);
                    Marshal.WriteByte(batch.Logits, cursor, (byte)(p == input.Length - 1 ? 1 : 0));
                }
                ends[seq] = cursor - 1;
            }
            batch.Count = cursor;
            llama_memory_clear(memory, 1);
            if (llama_decode(ctx, batch) != 0) throw new InvalidOperationException();
            var result = new double[requests.Count][];
            for (int i = 0; i < requests.Count; i++)
            {
                nint data = llama_get_logits_ith(ctx, ends[i]);
                if (data == 0) throw new InvalidOperationException();
                var logits = codes.Take(requests[i].Choices).Select(code =>
                    (double)BitConverter.Int32BitsToSingle(Marshal.ReadInt32(data, code * sizeof(float)))).ToArray();
                result[i] = JevChoice.Probabilities(logits, temperature);
            }
            return result;
        }
        finally { llama_batch_free(batch); }
    }

    private static double Peak()
    {
        using var self = Process.GetCurrentProcess();
        return Math.Round(self.PeakWorkingSet64 / 1048576.0, 2);
    }

    private Request? Parse(JsonElement request, StreamWriter output)
    {
        object? id = null;
        try
        {
            var key = request.GetProperty("id");
            if (key.ValueKind == JsonValueKind.String) id = key.GetString();
            else if (key.TryGetInt64(out long number)) id = number;
            else throw new InvalidDataException();
            var state = request.GetProperty("state");
            var text = state.ValueKind switch
            {
                JsonValueKind.String => state.GetString()!,
                JsonValueKind.Array or JsonValueKind.Object => JsonSerializer.Serialize(state, Compact),
                _ => throw new InvalidDataException()
            };
            var question = request.GetProperty("question").GetString() ?? throw new InvalidDataException();
            var choices = request.GetProperty("options");
            if (choices.GetArrayLength() is < 2 or > 16) throw new InvalidDataException();
            var labels = choices.EnumerateArray().Select(v => v.GetString() ?? throw new InvalidDataException()).ToArray();
            return Encode(id ?? throw new InvalidDataException(), text, question, labels);
        }
        catch (Exception e) when (e is InvalidDataException or JsonException or KeyNotFoundException or
            InvalidOperationException or ArithmeticException or ArgumentException)
        {
            output.WriteLine(JsonSerializer.Serialize(new { id, ok = false, error = "Invalid input" }));
            return null;
        }
    }

    private void Dispatch(ReadOnlySpan<byte> line, StreamWriter output)
    {
        if (line.StartsWith(Encoding.UTF8.Preamble)) line = line[Encoding.UTF8.Preamble.Length..];
        var root = JsonSerializer.Deserialize<JsonElement>(line);
        JsonElement[] items = root.ValueKind == JsonValueKind.Array ? root.EnumerateArray().ToArray() : [root];
        if (items.Length < 1 || items.Length > capacity) throw new InvalidDataException();
        var watch = Stopwatch.StartNew();
        var requests = items.Select(r => Parse(r, output)).OfType<Request>().ToArray();
        if (requests.Length == 0) return;
        var scores = Decode(requests);
        double ms = Math.Round(watch.Elapsed.TotalMilliseconds, 2);
        var batch = ++batchId;
        var totalTokens = requests.Sum(r => r.Input.Length);
        for (int i = 0; i < requests.Length; i++)
        {
            var probabilities = scores[i];
            int index = Array.IndexOf(probabilities, probabilities.Max());
            output.WriteLine(JsonSerializer.Serialize(new { id = requests[i].Id, ok = true, index, probabilities, ms,
                batch, sequences = scores.Length, sequence = i, totalTokens,
                tokens = requests[i].Input.Length, peak_mib = Peak() }));
        }
    }

    private void Serve(Stream input, StreamWriter output)
    {
        byte[] chunk = new byte[8192], line = new byte[LineLimit * capacity + 8];
        int size = 0;
        void Reply()
        {
            Dispatch(line.AsSpan(0, size), output);
            size = 0;
        }
        while (true)
        {
            int length = input.Read(chunk);
            if (length == 0) break;
            foreach (var b in chunk.AsSpan(0, length))
            {
                if (b == '\n') Reply();
                else if (size < line.Length) line[size++] = b;
                else throw new InvalidDataException();
            }
        }
        if (size > 0) Reply();
    }

    public static int Run(string modelDir, bool gpu)
    {
        try
        {
            using var worker = new JevWorker();
            using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))
                { AutoFlush = true, NewLine = "\n" };
            using var input = Console.OpenStandardInput();
            try { worker.Open(modelDir, gpu); }
            catch (Exception)
            {
                output.WriteLine(JsonSerializer.Serialize(new { ready = false, error = "Local model self-test failed" }));
                return 1;
            }
            output.WriteLine(JsonSerializer.Serialize(new { ready = true, device = worker.device, capacity = worker.capacity, peak_mib = Peak() }));
            worker.Serve(input, output);
            return 0;
        }
        catch (Exception) { return 1; }
    }

    public void Dispose()
    {
        if (ctx != 0) llama_free(ctx);
        if (model != 0) llama_model_free(model);
        if (devices != 0) Marshal.FreeHGlobal(devices);
        if (initialized) llama_backend_free();
        devices = model = ctx = 0;
        initialized = false;
    }
}
