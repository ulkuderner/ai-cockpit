import { describe, it, expect, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "../../i18n";
import { DocumentTitle } from "../DocumentTitle";

describe("DocumentTitle (multi-user routes)", () => {
  beforeEach(() => {
    i18n.changeLanguage("tr");
  });
  it.each([
    ["/giris", "Giriş"],
    ["/kullanicilar", "Kullanıcılar"],
    ["/profil", "Profil"],
  ])("%s -> %s", (path, title) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <DocumentTitle />
      </MemoryRouter>
    );
    expect(document.title).toBe(`${title} · AI Cockpit`);
  });
});
