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

  test("English workout day menu, type labels, and toast titles use Title Case", () => {
    const en = JSON.parse(
      readFileSync(join(REPO_ROOT, "src/lib/locales/en/translation.json"), "utf8")
    );
    const fitness = en.apps.fitness;

    expect(fitness.workouts.moreActions).toBe("More");
    expect(fitness.workouts.type).toBe("Type");
    expect(fitness.workouts.copyExercises).toBe("Copy Exercises");
    expect(fitness.workouts.paste).toBe("Paste");
    expect(fitness.menu.copyDay).toBe("Copy Day");
    expect(fitness.menu.pasteDay).toBe("Paste Day");
    expect(fitness.toasts.copiedExercises_one).toBe("Copied {{count}} Exercise");
    expect(fitness.toasts.copiedExercises_other).toBe("Copied {{count}} Exercises");
    expect(fitness.toasts.pastedExercises_one).toBe("Pasted {{count}} Exercise");
    expect(fitness.toasts.pastedExercises_other).toBe("Pasted {{count}} Exercises");
    expect(fitness.toasts.pastedExercisesSkipped_one).toBe(
      "Pasted {{count}} Exercise ({{skipped}} Already Logged)"
    );
    expect(fitness.toasts.pastedExercisesSkipped_other).toBe(
      "Pasted {{count}} Exercises ({{skipped}} Already Logged)"
    );
    expect(fitness.focus).toEqual({
      upper: "Upper Body",
      lower: "Lower Body",
      push: "Push",
      pull: "Pull",
      legs: "Legs",
      core: "Core",
      cardio: "Cardio",
      full: "Full Body",
      rest: "Rest",
    });
  });

  test("all locales define workout day menu and clipboard keys matching Edit menu terms", () => {
    const localesDir = join(REPO_ROOT, "src/lib/locales");
    const locales = readdirSync(localesDir).sort();
    expect(locales.length).toBe(11);
    const enFitness = JSON.parse(
      readFileSync(join(localesDir, "en/translation.json"), "utf8")
    ).apps.fitness;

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

      // Paste matches the Edit menu Paste label in every locale
      expect(fitness.workouts.paste).toBe(catalog.common.menu.paste);

      if (locale !== "en") {
        expect(fitness.menu.copyDay).not.toBe(enFitness.menu.copyDay);
        expect(fitness.menu.pasteDay).not.toBe(enFitness.menu.pasteDay);
        expect(fitness.workouts.moreActions).not.toBe(enFitness.workouts.moreActions);
        expect(fitness.workouts.copyExercises).not.toBe(enFitness.workouts.copyExercises);
        expect(fitness.workouts.paste).not.toBe(enFitness.workouts.paste);
        expect(fitness.toasts.pasteAllDuplicate).not.toBe(enFitness.toasts.pasteAllDuplicate);
        if (locale !== "fr") {
          expect(fitness.workouts.type).not.toBe(enFitness.workouts.type);
        }
      }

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
          expect(phrase.replace(/\{\{[^}]+\}\}/gu, "")).not.toMatch(/[A-Za-z]/u);
        }
        const copyTerm = catalog.common.menu.copy;
        expect(fitness.menu.copyDay).toContain(copyTerm);
        expect(fitness.workouts.copyExercises).toContain(copyTerm);
      }
    }
  });
});
