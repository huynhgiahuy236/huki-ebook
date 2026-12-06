import { NotificationGateway } from "./notification.gateway";

describe("NotificationGateway", () => {
  const jwt = { verifyAsync: jest.fn() };
  const gateway = new NotificationGateway(jwt as any);

  beforeEach(() => jest.clearAllMocks());

  it("authenticates the socket and joins the recipient room", async () => {
    jwt.verifyAsync.mockResolvedValue({ sub: "user-1", role: "USER" });
    const client = {
      handshake: { auth: { token: "access-token" }, headers: {} },
      data: {},
      join: jest.fn(),
      disconnect: jest.fn(),
    };
    await gateway.handleConnection(client as any);
    expect(jwt.verifyAsync).toHaveBeenCalledWith("access-token", expect.anything());
    expect(client.join).toHaveBeenCalledWith("user:user-1");
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it("emits notifications only to the recipient room", () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    (gateway as any).server = { to };
    gateway.notification("user-1", { id: "notification-1" });
    expect(to).toHaveBeenCalledWith("user:user-1");
    expect(emit).toHaveBeenCalledWith("notification", {
      id: "notification-1",
    });
  });

  it("emits escrow updates to Admin and only the supplied seller scopes", () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    (gateway as any).server = { to };

    gateway.emitEscrowUpdate(
      { eventType: "ORDER_ITEMS_CANCELLED" },
      ["store-1", "owner-1", "store-1"],
    );

    expect(to).toHaveBeenCalledWith("admin_channel");
    expect(to).toHaveBeenCalledWith("business_user:store-1");
    expect(to).toHaveBeenCalledWith("store:store-1");
    expect(to).toHaveBeenCalledWith("business:owner-1");
    expect(emit).toHaveBeenCalledWith("escrow:updated", {
      eventType: "ORDER_ITEMS_CANCELLED",
    });
  });
});
