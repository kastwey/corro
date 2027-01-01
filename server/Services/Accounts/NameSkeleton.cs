using System.Globalization;
using System.Text;

namespace CorroServer.Services.Accounts;

/// <summary>
/// What a typed name LOOKS and SOUNDS like once everything that only pretends to differ is taken
/// out — the form in which a guest's name is compared with the usernames people hold.
///
/// A username's alphabet is narrow so that it cannot be forged (see <see cref="PlayerHandle"/>).
/// A guest's name has no such alphabet: it may be "Ana María" or "李雷", and should. That freedom
/// was also the way round the defence — "kаstwey" with a Cyrillic а is not a username, so it was
/// never compared with one, and it was seated next to the real kastwey looking and reading
/// exactly like them. The skeleton is what closes that: two names with the same skeleton are the
/// same name to everybody at the table.
///
/// It folds, in order: compatibility forms (full-width and styled letters, ligatures), accents
/// and every other combining mark, invisible format characters (zero-width spaces and joiners,
/// direction marks), case, the Cyrillic and Greek letters that are drawn like a Latin one, and
/// punctuation or symbols stuck to the name. Spaces are kept: "kast wey" is visibly and audibly
/// two words.
///
/// The table below is deliberately the COMMON look-alikes, not the whole Unicode confusables
/// file: it covers the scripts a keyboard layout actually produces. It is a fence against casual
/// impersonation, and the skeleton is never stored or shown, so widening it later changes nothing
/// for names already in use.
/// </summary>
public static class NameSkeleton
{
	/// <summary>Letters of other scripts that render as a Latin letter. Matched BEFORE case is
	/// folded, because some pairs only look alike in one case (Cyrillic "Н" is an H, "н" is not).</summary>
	private static readonly Dictionary<char, char> LookAlikes = new()
	{
		// Cyrillic, lower case.
		['а'] = 'a', ['в'] = 'b', ['с'] = 'c', ['ԁ'] = 'd', ['е'] = 'e', ['һ'] = 'h', ['і'] = 'i',
		['ј'] = 'j', ['к'] = 'k', ['ӏ'] = 'l', ['м'] = 'm', ['о'] = 'o', ['р'] = 'p', ['ԛ'] = 'q',
		['ѕ'] = 's', ['т'] = 't', ['ѵ'] = 'v', ['ԝ'] = 'w', ['х'] = 'x', ['у'] = 'y', ['ү'] = 'y',
		// Cyrillic, upper case.
		['А'] = 'a', ['В'] = 'b', ['С'] = 'c', ['Е'] = 'e', ['Н'] = 'h', ['І'] = 'i', ['Ј'] = 'j',
		['К'] = 'k', ['М'] = 'm', ['О'] = 'o', ['Р'] = 'p', ['Ѕ'] = 's', ['Т'] = 't', ['Ѵ'] = 'v',
		['Ԝ'] = 'w', ['Х'] = 'x', ['У'] = 'y', ['Ү'] = 'y', ['Ӏ'] = 'l',
		// Greek, lower case.
		['α'] = 'a', ['ε'] = 'e', ['ι'] = 'i', ['κ'] = 'k', ['ν'] = 'v', ['ο'] = 'o', ['ρ'] = 'p',
		['τ'] = 't', ['υ'] = 'u', ['χ'] = 'x', ['ω'] = 'w', ['ϲ'] = 'c', ['ϳ'] = 'j',
		// Greek, upper case.
		['Α'] = 'a', ['Β'] = 'b', ['Ε'] = 'e', ['Ζ'] = 'z', ['Η'] = 'h', ['Ι'] = 'i', ['Κ'] = 'k',
		['Μ'] = 'm', ['Ν'] = 'n', ['Ο'] = 'o', ['Ρ'] = 'p', ['Τ'] = 't', ['Υ'] = 'y', ['Χ'] = 'x',
		// Latin letters no decomposition turns into their plain form.
		['ı'] = 'i', ['ł'] = 'l', ['Ł'] = 'l', ['ø'] = 'o', ['Ø'] = 'o', ['đ'] = 'd', ['Đ'] = 'd',
	};

	/// <summary>The skeleton of a name; empty when nothing but decoration was typed.</summary>
	public static string Of(string? name)
	{
		if (string.IsNullOrEmpty(name))
		{
			return string.Empty;
		}

		// Compatibility DEcomposition: styled and full-width letters become plain ones, and an
		// accented letter becomes its base followed by a mark that the loop below drops.
		var decomposed = name.Normalize(NormalizationForm.FormKD);
		var skeleton = new StringBuilder(decomposed.Length);
		foreach (var c in decomposed)
		{
			if (LookAlikes.TryGetValue(c, out var latin))
			{
				skeleton.Append(latin);
				continue;
			}

			switch (char.GetUnicodeCategory(c))
			{
				// Invisible, or drawn on top of another letter: nothing anybody reads.
				case UnicodeCategory.Format:
				case UnicodeCategory.Control:
				case UnicodeCategory.NonSpacingMark:
				case UnicodeCategory.SpacingCombiningMark:
				case UnicodeCategory.EnclosingMark:
				case UnicodeCategory.Surrogate:
				case UnicodeCategory.PrivateUse:
				case UnicodeCategory.OtherNotAssigned:
				// Stuck to a name without changing whose name it is: "kastwey." and "«kastwey»".
				case UnicodeCategory.ConnectorPunctuation when c != '_':
				case UnicodeCategory.DashPunctuation:
				case UnicodeCategory.OpenPunctuation:
				case UnicodeCategory.ClosePunctuation:
				case UnicodeCategory.InitialQuotePunctuation:
				case UnicodeCategory.FinalQuotePunctuation:
				case UnicodeCategory.OtherPunctuation:
				case UnicodeCategory.MathSymbol:
				case UnicodeCategory.CurrencySymbol:
				case UnicodeCategory.ModifierSymbol:
				case UnicodeCategory.OtherSymbol:
					continue;
				case UnicodeCategory.SpaceSeparator:
				case UnicodeCategory.LineSeparator:
				case UnicodeCategory.ParagraphSeparator:
					skeleton.Append(' ');
					continue;
				default:
					skeleton.Append(char.ToLowerInvariant(c));
					continue;
			}
		}

		return skeleton.ToString().Trim();
	}
}
