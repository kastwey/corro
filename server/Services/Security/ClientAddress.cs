namespace CorroServer.Services.Security;

/// <summary>Who a request comes from, for the per-address limits: the address the forwarded
/// headers middleware resolved (see <see cref="SecurityPipeline"/>). IPv6 is reduced to its /64,
/// which is what one subscriber holds — a limit on single IPv6 addresses limits nobody.</summary>
public static class ClientAddress
{
	public const string Unknown = "unknown";

	public static string Of(HttpContext? context) => Of(context?.Connection.RemoteIpAddress);

	public static string Of(System.Net.IPAddress? address)
	{
		if (address is null)
		{
			return Unknown;
		}

		if (address.IsIPv4MappedToIPv6)
		{
			address = address.MapToIPv4();
		}

		if (address.AddressFamily != System.Net.Sockets.AddressFamily.InterNetworkV6)
		{
			return address.ToString();
		}

		var bytes = address.GetAddressBytes();
		Array.Clear(bytes, 8, 8);
		return new System.Net.IPAddress(bytes) + "/64";
	}
}
