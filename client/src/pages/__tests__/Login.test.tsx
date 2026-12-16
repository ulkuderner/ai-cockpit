import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "../../i18n";
import { Login } from "../Login";

const at = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Login />
    </MemoryRouter>
  );

describe("Login", () => {
  beforeEach(() => i18n.changeLanguage("tr"));

  it("shows the Turkish text for an error code", () => {
    at("/giris?hata=alan");
    expect(screen.getByRole("alert")).toHaveTextContent("Yalnız şirket hesabıyla");
  });

  it("shows the kurulum text", () => {
    at("/giris?hata=kurulum");
    expect(screen.getByRole("alert")).toHaveTextContent("henüz çok kullanıcılı kipte değil");
  });

  it("falls back to the generic text for an unknown code", () => {
    at("/giris?hata=xyz");
    expect(screen.getByRole("alert")).toHaveTextContent("Giriş yapılamadı, tekrar deneyin.");
  });

  it("links the button to the Google start endpoint", () => {
    at("/giris");
    expect(screen.getByRole("link", { name: /Google/ })).toHaveAttribute(
      "href",
      "/api/auth/google/start"
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
