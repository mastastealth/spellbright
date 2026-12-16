from __future__ import annotations

import re

from app.words import WordBank, mask_clue

POINTS = {
    **{letter: 1 for letter in "aeioulnstr"},
    "d": 2, "g": 2, "b": 3, "c": 3, "m": 3, "p": 3,
    "f": 4, "h": 4, "v": 4, "w": 4, "y": 4, "k": 5, "j": 8, "x": 8, "q": 10, "z": 10,
}


def test_grade_counts_order_and_ids() -> None:
    bank = WordBank()
    assert len(bank) == 1439
    assert [len(bank.grade(g)) for g in (1, 2, 3)] == [287, 576, 576]
    assert len({w.id for w in bank.words}) == len(bank.words)
    for grade in (1, 2, 3):
        words = bank.grade(grade)
        assert [w.order for w in words] == list(range(1, len(words) + 1))
        assert all(w.grade == grade for w in words)
        assert sorted({w.week for w in words}) == list(range(1, 37))
        for word in words:
            assert re.fullmatch(r"[a-z]+(?:'[a-z]+)?", word.word), word
            assert word.points == sum(POINTS[ch] for ch in word.word if ch in POINTS)
            assert word.id == f"g{grade}-w{word.week:02d}-{word.position:02d}"
    # Grade 1 lists "not" twice; only its first appearance is kept.
    assert [w.id for w in bank.grade(1) if w.word == "not"] == ["g1-w08-04"]


def test_word_shelf_examples_and_apostrophes() -> None:
    bank = WordBank()
    grade1 = [w.word for w in bank.grade(1)]
    assert grade1[:12] == ["the", "of", "and", "that", "cat", "mat", "sat", "hat", "to", "in", "is", "you"]
    assert grade1[-4:] == ["need", "free", "grass", "summer"]

    grade3 = bank.grade(3)
    contractions = [w for w in grade3 if "'" in w.word]
    assert len(contractions) == 27
    assert all(w.clue is not None for w in contractions if w.word in {"they're", "we're", "we'll", "you're"})
    multiplication = next(w for w in grade3 if w.word == "multiplication")
    assert multiplication.points == 20
    assert len(multiplication.word) == 14
    assert not any("’" in w.word or "’" in w.display for w in bank.words)


def test_quiet_grades_and_proper_noun_display() -> None:
    bank = WordBank()
    america = bank.get("g2-w20-04")
    assert america is not None
    assert (america.word, america.display, america.points) == ("america", "America", 11)
    assert bank.get("missing") is None


def test_every_clue_has_exactly_one_target_and_a_masked_version() -> None:
    bank = WordBank()
    clue_words = [w for w in bank.words if w.clue]
    assert len(clue_words) == 71
    assert len({w.word for w in clue_words}) == 65
    for word in clue_words:
        pattern = re.compile(rf"(?<![A-Za-z']){re.escape(word.display)}(?![A-Za-z'])", re.IGNORECASE)
        assert len(pattern.findall(word.clue)) == 1, (word.word, word.clue)
        assert word.masked_clue is not None
        assert "_____" in word.masked_clue
        assert word.word not in word.masked_clue.lower().replace("_", " ")

    to_word = next(w for w in bank.grade(1) if w.word == "to")
    assert to_word.clue == "We walk to school every morning."
    assert to_word.masked_clue == "We walk _____ school every morning."
    theyre = next(w for w in bank.grade(3) if w.word == "they're")
    assert theyre.clue == "The twins said they're coming to the party."
    assert theyre.masked_clue == "The twins said _____ coming to the party."


def test_mask_clue_respects_word_boundaries() -> None:
    assert mask_clue("Would you like an apple or a pear?", "or") == "Would you like an apple _____ a pear?"
    assert mask_clue("I want to play too.", "to") == "I want _____ play too."
    assert mask_clue("I want to play too.", "too") == "I want to play _____."
    assert mask_clue("We're making cookies.", "we're") == "_____ making cookies."


def test_mask_clue_requires_exactly_one_whole_word_match() -> None:
    import pytest

    with pytest.raises(ValueError):
        mask_clue("No target here.", "cat")
    with pytest.raises(ValueError):
        mask_clue("The story is short.", "or")  # substring only, not the whole word "or"
    with pytest.raises(ValueError):
        mask_clue("A cat saw a cat.", "cat")  # ambiguous: target appears twice
