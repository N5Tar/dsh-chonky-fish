using System;
using System.Globalization;
using System.Linq;
using System.Speech.Recognition;
using System.Text;
using System.Text.Json;
using System.Windows;

namespace ChonkyFish;

internal sealed partial class Workspace
{
    private SpeechRecognitionEngine? recognizer;
    private string? recording;
    private readonly StringBuilder transcript = new();
    private bool finishing;

    private void SpeechEvent(string id, string phase, string? text = null, double level = 0)
    {
        if (recording == id) Reply(new { type = "speech", id, phase, text, level });
    }

    private void EndSpeech()
    {
        recording = null;
        finishing = false;
        transcript.Clear();
        var old = recognizer;
        recognizer = null;
        if (old == null) return;
        try { old.RecognizeAsyncCancel(); }
        catch (InvalidOperationException) { }
        finally { old.Dispose(); }
    }

    private void Dictate(string requestId, JsonElement input)
    {
        string? id = null;
        try
        {
            id = input.GetProperty("id").GetString();
            if (!Guid.TryParseExact(id, "D", out _)) throw new JsonException();
            switch (input.GetProperty("action").GetString())
            {
                case "start" when recording == null && CanPrompt && !smoke:
                    recording = id;
                    var language = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
                    var installed = SpeechRecognitionEngine.InstalledRecognizers();
                    var selected = installed.FirstOrDefault(r => r.Culture.TwoLetterISOLanguageName == language) ?? installed.First();
                    var engine = recognizer = new SpeechRecognitionEngine(selected);
                    engine.LoadGrammar(new DictationGrammar());
                    engine.SetInputToDefaultAudioDevice();
                    engine.AudioLevelUpdated += (_, e) => Dispatcher.InvokeAsync(() =>
                        SpeechEvent(id, "level", level: e.AudioLevel / 100.0));
                    engine.SpeechHypothesized += (_, e) => Dispatcher.InvokeAsync(() =>
                        SpeechEvent(id, "partial", transcript.ToString() + e.Result.Text));
                    engine.SpeechRecognized += (_, e) => Dispatcher.InvokeAsync(() =>
                    {
                        if (recording != id) return;
                        if (transcript.Length != 0 && selected.Culture.TwoLetterISOLanguageName != "zh") transcript.Append(' ');
                        transcript.Append(e.Result.Text);
                        SpeechEvent(id, "partial", transcript.ToString());
                    });
                    engine.RecognizeCompleted += (_, e) => Dispatcher.InvokeAsync(() =>
                    {
                        if (recording != id) return;
                        if (e.Error != null) SpeechEvent(id, "error", "语音识别失败，请检查麦克风和语音语言包。");
                        else SpeechEvent(id, e.Cancelled ? "cancelled" : "final", transcript.ToString());
                        EndSpeech();
                    });
                    engine.RecognizeAsync(RecognizeMode.Multiple);
                    SpeechEvent(id, "recording");
                    break;
                case "stop" when id == recording && !finishing:
                    finishing = true;
                    SpeechEvent(id, "transcribing");
                    recognizer!.RecognizeAsyncStop();
                    break;
                case "cancel" when id == recording:
                    SpeechEvent(id, "cancelled");
                    EndSpeech();
                    break;
                default: throw new InvalidOperationException();
            }
            Reply(new { requestId, ok = true });
        }
        catch (Exception)
        {
            if (id == recording) EndSpeech();
            Reply(new { requestId, ok = false, error = "无法听写，请在 Windows 设置中允许麦克风访问，并安装语音识别语言包。" });
        }
    }

    private void OnSpeechVisibilityChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (!IsVisible && recording is string id)
        {
            SpeechEvent(id, "cancelled");
            EndSpeech();
        }
    }
}
