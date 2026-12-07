#!/usr/bin/env bun
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../..");

describe("fitness workout day more menu wiring", () => {
  test("FitnessWorkoutsView replaces SmallSelect with the shared DropdownMenu + type submenu", () => {
    const source = readFileSync(
      join(REPO_ROOT, "src/apps/fitness/components/FitnessWorkoutsView.tsx"),
      "utf8"
    );
    expect(source).not.toContain("SmallSelect");
    expect(source).toContain('from "@/components/ui/dropdown-menu"');
    expect(source).toContain("DotsThree");
    expect(source).toContain("DropdownMenuSub");
    expect(source).toContain("DropdownMenuSubTrigger");
    expect(source).toContain("DropdownMenuSubContent");
    expect(source).toContain("DropdownMenuCheckboxItem");
    expect(source).toContain("apps.fitness.workouts.moreActions");
    expect(source).toContain("apps.fitness.workouts.type");
    expect(source).toContain("apps.fitness.workouts.copyExercises");
    expect(source).toContain("apps.fitness.workouts.paste");
  });

  test("FitnessMenuBar exposes Copy Day and Paste Day in the Plan menu", () => {
    const source = readFileSync(
      join(REPO_ROOT, "src/apps/fitness/components/FitnessMenuBar.tsx"),
      "utf8"
    );
    expect(source).toContain("apps.fitness.menu.copyDay");
    expect(source).toContain("apps.fitness.menu.pasteDay");
    expect(source).toContain("l.canCopyWorkoutDay");
    expect(source).toContain("l.canPasteWorkoutDay");
    expect(source).toContain("l.copyWorkoutDay()");
    expect(source).toContain("l.pasteWorkoutDay()");
  });

  test("all locales define workout day menu and clipboard keys without trailing Chinese periods", () => {
    const localesDir = join(REPO_ROOT, "src/lib/locales");
    const locales = readdirSync(localesDir).sort();
    expect(locales.length).toBe(11);

    for (const locale of locales) {
      const catalog = JSON.parse(
        readFileSync(join(localesDir, locale, "translation.json"), "utf8")
      );
      const fitness = catalog.apps.fitness;
      expect(typeof fitness.menu.copyDay).toBe("string");
      expect(typeof fitness.menu.pasteDay).toBe("string");
      expect(typeof fitness.workouts.moreActions).toBe("string");
      expect(typeof fitness.workouts.type).toBe("string");
      expect(typeof fitness.workouts.copyExercises).toBe("string");
      expect(typeof fitness.workouts.paste).toBe("string");
      expect(typeof fitness.toasts.copiedExercises_one).toBe("string");
      expect(typeof fitness.toasts.copiedExercises_other).toBe("string");
      expect(typeof fitness.toasts.pastedExercises_one).toBe("string");
      expect(typeof fitness.toasts.pastedExercises_other).toBe("string");
      expect(typeof fitness.toasts.pastedExercisesSkipped_one).toBe("string");
      expect(typeof fitness.toasts.pastedExercisesSkipped_other).toBe("string");
      expect(typeof fitness.toasts.pasteAllDuplicate).toBe("string");

      if (locale === "zh-TW" || locale === "zh-CN") {
        const phrases = [
          fitness.menu.copyDay,
          fitness.menu.pasteDay,
          fitness.workouts.moreActions,
          fitness.workouts.type,
          fitness.workouts.copyExercises,
          fitness.workouts.paste,
          fitness.toasts.copiedExercises_one,
          fitness.toasts.pastedExercises_one,
          fitness.toasts.pastedExercisesSkipped_one,
          fitness.toasts.pasteAllDuplicate,
        ];
        for (const phrase of phrases) {
          expect(phrase).not.toMatch(/。$/u);
        }
      }
    }
  });
});
