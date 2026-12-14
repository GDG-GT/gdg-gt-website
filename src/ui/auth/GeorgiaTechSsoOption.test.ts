// @vitest-environment jsdom
import { createElement } from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GeorgiaTechSsoOption from "./GeorgiaTechSsoOption";
const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: apiMock }));
afterEach(() => {
  cleanup();
  apiMock.mockReset();
});
describe("working campus sign-in controls", () => {
  it("hides unavailable workspace sign-in rather than implying access", async () => {
    apiMock.mockResolvedValue({ available: false });
    render(createElement(GeorgiaTechSsoOption));
    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("uses a form-specific server request and shows recoverable errors", async () => {
    apiMock
      .mockResolvedValueOnce({ available: true })
      .mockRejectedValueOnce(new Error("Use your current invitation."));
    render(
      createElement(GeorgiaTechSsoOption, {
        purpose: "form",
        slug: "fixture-form",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Verify with Georgia Tech" }),
    );
    await screen.findByRole("alert");
    expect(apiMock).toHaveBeenLastCalledWith("/sso/start", {
      method: "POST",
      body: { purpose: "form", slug: "fixture-form" },
    });
    expect(screen.getByRole("button")).toHaveProperty("disabled", false);
  });
  it("does not submit the surrounding form and retains the parent busy lock", async () => {
    apiMock.mockResolvedValue({ available: true });
    render(createElement(GeorgiaTechSsoOption, { disabled: true }));
    expect(await screen.findByRole("button")).toHaveProperty("type", "button");
    expect(screen.getByRole("button")).toHaveProperty("disabled", true);
  });
  it("discovers linking through the current account rather than the entrance cookie", async () => {
    apiMock
      .mockResolvedValueOnce({ available: true })
      .mockRejectedValueOnce(new Error("Campus sign-in is temporarily unavailable."));
    render(createElement(GeorgiaTechSsoOption, { link: true }));
    const button = await screen.findByRole("button", { name: "Connect Georgia Tech sign-in" });
    expect(apiMock).toHaveBeenCalledWith("/sso/options?link=1", { protected: true });
    fireEvent.click(button);
    await screen.findByRole("alert");
    expect(apiMock).toHaveBeenLastCalledWith("/sso/start", {
      method: "POST", protected: true,
      body: { purpose: "workspace", returnTo: "/admin", link: true },
    });
    expect(button).toHaveProperty("disabled", false);
  });
  it("rejects a redirect to an unexpected destination", async () => {
    apiMock
      .mockResolvedValueOnce({ available: true })
      .mockResolvedValueOnce({ url: "https://evil.example.test" });
    render(createElement(GeorgiaTechSsoOption));
    fireEvent.click(await screen.findByRole("button"));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain(
      "unexpected destination",
    );
  });
});
