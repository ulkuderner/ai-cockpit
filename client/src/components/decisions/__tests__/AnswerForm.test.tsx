/**
 * @file AnswerForm.test.tsx
 * @description AnswerForm: request bodies for single, multi and own-text answers, Gönder disabled when empty, server error shown inline, reload on success and on 409.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import i18n from "i18next";

vi.mock("../../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, cockpit: { answerRunQuestion: vi.fn(() => Promise.resolve({})) } };
});

import { AnswerForm } from "../AnswerForm";
import { cockpit } from "../../../lib/cockpit";

const options = [{ label: "SQLite", description: "Tek dosya" }, { label: "PostgreSQL" }];
const onDone = vi.fn();

function setup(multiSelect = false) {
  render(
    <AnswerForm
      runId="r1"
      qid="q1"
      index={0}
      question="Hangi veritabanı?"
      options={options}
      multiSelect={multiSelect}
      onDone={onDone}
    />
  );
}
const send = () => screen.getByRole("button", { name: /^Gönder/ });

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("tr");
});

describe("AnswerForm", () => {
  it("disables Gönder until something is chosen or typed", () => {
    setup();
    expect(send()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Kendi cevabım/), { target: { value: "  " } });
    expect(send()).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    expect(send()).toBeEnabled();
  });

  it("groups options in a fieldset labelled by the question", () => {
    setup();
    expect(screen.getByRole("group", { name: "Hangi veritabanı?" })).toBeInTheDocument();
  });

  it("sends one label for a single-select answer", async () => {
    setup();
    fireEvent.click(screen.getByRole("radio", { name: /PostgreSQL/ }));
    fireEvent.click(send());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(cockpit.answerRunQuestion).toHaveBeenCalledWith("r1", "q1", {
      index: 0,
      selected: ["PostgreSQL"],
    });
  });

  it("sends several labels for a multi-select answer", async () => {
    setup(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /SQLite/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /PostgreSQL/ }));
    fireEvent.click(screen.getByRole("button", { name: "Gönder (2 seçili)" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(cockpit.answerRunQuestion).toHaveBeenCalledWith("r1", "q1", {
      index: 0,
      selected: ["SQLite", "PostgreSQL"],
    });
  });

  it("sends own text with no selection", async () => {
    setup();
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    fireEvent.change(screen.getByLabelText(/Kendi cevabım/), { target: { value: " DuckDB " } });
    fireEvent.click(send());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(cockpit.answerRunQuestion).toHaveBeenCalledWith("r1", "q1", {
      index: 0,
      selected: [],
      other: "DuckDB",
    });
  });

  it("shows the server error inline and does not reload on 400", async () => {
    vi.mocked(cockpit.answerRunQuestion).mockRejectedValueOnce(
      Object.assign(new Error("Geçersiz cevap"), { status: 400 })
    );
    setup();
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    fireEvent.click(send());
    expect(await screen.findByRole("alert")).toHaveTextContent("Geçersiz cevap");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("reloads on 409", async () => {
    vi.mocked(cockpit.answerRunQuestion).mockRejectedValueOnce(
      Object.assign(new Error("Soru kapandı"), { status: 409 })
    );
    setup();
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    fireEvent.click(send());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
