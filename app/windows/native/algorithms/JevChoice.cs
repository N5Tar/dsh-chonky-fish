using System;
using System.IO;
using System.Linq;
using System.Text;

namespace ChonkyFish;

// Protocol v2 for turion-ai/turion-jev-0.8b-GGUF at 1b4588254a215d6c2edc8fe33784615ed38cfcf9.
// The model is trained to score a single token per action, without generating a reply.
internal static class JevChoice
{
    private static string Clean(string value)
    {
        if (value.Contains('\0')) throw new InvalidDataException();
        return string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            .Replace("<|", "< |").Replace("<think>", "< think>").Replace("</think>", "< /think>");
    }

    private static string Render(string state, string question, string options, char end)
    {
        const string system = "You are a decision engine. Read the state, then answer the question by choosing " +
                              "exactly one option. Reply with the option code only.";
        var request = $"Questions about this state:\n- {question}\n\nState:\n{state}\n\n" +
                      $"Question:\n{question}\nChoose the single best option.\n\nOptions:\n{options}\n\n" +
                      $"Answer with the code of one option (A to {end}).";
        if (request.EnumerateRunes().Count() <= 12000)
            request += "\n\nThe same request again:\n\n" + request;
        return $"<|im_start|>system\n{system}<|im_end|>\n<|im_start|>user\n{request}<|im_end|>\n" +
               "<|im_start|>assistant\n<think>\n\n</think>\n\n";
    }

    public static int Encode(string state, string question, string[] labels, int context, Func<string, int> tokenize)
    {
        state = Clean(state);
        if (state.Length == 0) state = "(empty)";
        question = Clean(question);
        if (labels.Length is < 2 or > 16 || question.Length == 0) throw new InvalidDataException();
        var choices = labels.Select(Clean).ToArray();
        if (choices.Any(string.IsNullOrEmpty) || choices.Distinct().Count() != choices.Length)
            throw new InvalidDataException();
        var options = string.Join('\n', choices.Select((label, i) => $"{(char)('A' + i)}) {label}"));
        for (int attempt = 0; attempt < 20; attempt++)
        {
            int n = tokenize(Render(state, question, options, (char)('A' + labels.Length - 1)));
            if (n > 0 && n <= context) return n;
            // If the page is too long retain its beginning and end, never truncate actions.
            var runes = state.EnumerateRunes().ToArray();
            if (n == 0 || runes.Length <= 20) break;
            int size = Math.Max(8, (int)(runes.Length * Math.Min(0.8, context / Math.Abs((double)n))));
            var next = new StringBuilder();
            for (int i = 0; i < size * 2 / 3; i++) next.Append(runes[i]);
            next.Append(" … ");
            for (int i = runes.Length - size / 3; i < runes.Length; i++) next.Append(runes[i]);
            state = next.ToString();
        }
        throw new InvalidDataException();
    }

    public static double[] Probabilities(double[] logits, double temperature)
    {
        if (logits.Any(n => !double.IsFinite(n))) throw new ArithmeticException();
        double top = logits.Max() / temperature;
        var values = logits.Select(n => Math.Exp(n / temperature - top)).ToArray();
        double total = values.Sum();
        return values.Select(n => n / total).ToArray();
    }
}
