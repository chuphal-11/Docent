"""Heading-path tracking and contextual child prefixes (no models, no network)."""

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter

from rag.chunking import (
    ContextualChildSplitter,
    HeadingAwareSplitter,
    find_headings,
    heading_path_at,
    informative_crumbs,
)

DOC = """# ZX Bank ATM Locations

Intro line.

## Bangalore

### Malleshwaram

- Orion Mall, Dr Rajkumar Rd, 560055

## Chennai

- Phoenix Mall, Velachery Rd, 600042
"""


def test_find_headings_reports_level_and_title():
    assert [(lvl, title) for _, lvl, title in find_headings(DOC)] == [
        (1, "ZX Bank ATM Locations"),
        (2, "Bangalore"),
        (3, "Malleshwaram"),
        (2, "Chennai"),
    ]


def test_hash_inside_text_is_not_a_heading():
    headings = find_headings("Call #1800 now\n#notahashtag\n# Real Heading\n")
    assert [t for _, _, t in headings] == ["Real Heading"]


def test_heading_path_nests_deeper_levels():
    headings = find_headings(DOC)
    offset = DOC.index("Orion Mall")
    assert [t for _, t in heading_path_at(headings, offset)] == [
        "ZX Bank ATM Locations",
        "Bangalore",
        "Malleshwaram",
    ]


def test_same_level_heading_replaces_rather_than_nests():
    """The bug this guards: Chennai content must not inherit Bangalore."""
    headings = find_headings(DOC)
    offset = DOC.index("Phoenix Mall")
    path = [t for _, t in heading_path_at(headings, offset)]
    assert path == ["ZX Bank ATM Locations", "Chennai"]
    assert "Bangalore" not in path
    assert "Malleshwaram" not in path


def test_base_context_is_inherited_by_a_chunk_starting_mid_section():
    """A child beginning after its heading still knows the section."""
    tail = "- Orion Mall, Dr Rajkumar Rd, 560055"
    inherited = [(1, "ZX Bank ATM Locations"), (2, "Bangalore")]
    path = heading_path_at(find_headings(tail), 0, base=inherited)
    assert [t for _, t in path] == ["ZX Bank ATM Locations", "Bangalore"]


def _split(cls, size):
    base = RecursiveCharacterTextSplitter(chunk_size=size, chunk_overlap=0)
    doc = Document(page_content=DOC, metadata={"source": "ATM Locations.md"})
    return cls(base).split_documents([doc])


def test_parent_splitter_records_path_but_leaves_text_untouched():
    chunks = _split(HeadingAwareSplitter, 80)
    assert all("heading_path" in c.metadata for c in chunks)
    # Text must be byte-identical to the source: parents go to the LLM.
    assert all(c.page_content in DOC for c in chunks)


def test_city_token_reaches_a_chunk_that_lacked_one():
    """The whole point: an address chunk becomes findable by its city."""
    chunks = _split(ContextualChildSplitter, 60)
    phoenix = next(c for c in chunks if "Phoenix Mall" in c.page_content)
    assert "Chennai" in phoenix.page_content
    assert "Bangalore" not in phoenix.page_content


def test_redundant_crumb_is_dropped():
    """A document title that merely repeats the H1 must not be prepended twice."""
    assert informative_crumbs(
        ["(UPI) – ZX Bank Asia", "Unified Payments Interface (UPI) – ZX Bank Asia"],
        "Some body text.",
    ) == ["Unified Payments Interface (UPI) – ZX Bank Asia"]


def test_crumb_already_present_in_the_chunk_is_dropped():
    """List documents repeat the city in every address, so it adds nothing."""
    body = "1. Indian Oil, CG Road, Ahmedabad, Gujarat - 380009"
    assert informative_crumbs(["ATM Locations", "Ahmedabad - Gujarat"], body) == ["ATM Locations"]


def test_crumb_is_kept_when_it_adds_even_one_new_token():
    """Partial overlap still earns its place: 'Gujarat' is not in the body."""
    body = "1. Indian Oil, CG Road, Ahmedabad - 380009"
    assert "Ahmedabad - Gujarat" in informative_crumbs(["ATM Locations", "Ahmedabad - Gujarat"], body)


def test_crumbs_are_kept_when_they_add_new_tokens():
    assert informative_crumbs(["ATM Locations", "Chennai"], "Phoenix Mall, Velachery Rd") == [
        "ATM Locations",
        "Chennai",
    ]


def test_child_prefix_is_omitted_entirely_when_nothing_is_missing():
    body = "ZX Bank ATM Locations Bangalore Malleshwaram Orion Mall"
    assert informative_crumbs(["ZX Bank ATM Locations", "Bangalore", "Malleshwaram"], body) == []


# --- Section-aware parent splitting -------------------------------------

from rag.chunking import SectionAwareSplitter, split_sections  # noqa: E402
from langchain_text_splitters import RecursiveCharacterTextSplitter  # noqa: E402


def _sectioned(size: int) -> SectionAwareSplitter:
    return SectionAwareSplitter(
        RecursiveCharacterTextSplitter(chunk_size=size, chunk_overlap=0)
    )


def test_split_sections_keeps_heading_with_its_body():
    text = "preamble\n\n## A\n\nalpha\n\n## B\n\nbeta\n"
    parts = split_sections(text)
    assert parts[0].strip() == "preamble"
    assert parts[1].startswith("## A") and "alpha" in parts[1]
    assert parts[2].startswith("## B") and "beta" in parts[2]


def test_split_sections_handles_text_with_no_headings():
    assert split_sections("just prose, no headings") == ["just prose, no headings"]
    assert split_sections("   ") == []


def test_no_chunk_ends_on_a_heading():
    """The defect this splitter exists to fix.

    Mirrors the real failure: a city directory whose parent chunk ended on
    "## 6. **Kolkata, West Bengal**" with the station list under it pushed into
    the following chunk, making the document unanswerable despite ranking first.
    """
    cities = ["Mumbai", "Delhi", "Bangalore", "Hyderabad", "Chennai", "Kolkata", "Pune"]
    text = "# Railway Station ATMs\n\n" + "".join(
        f"\n## {i}. **{c}, India**\n\n- Stations:\n    - {c} Junction\n    - {c} Central\n"
        for i, c in enumerate(cities, start=1)
    )
    chunks = _sectioned(400).split_text(text)

    for chunk in chunks:
        last = chunk.strip().splitlines()[-1].strip()
        assert not last.startswith("#"), f"chunk ends on a heading: {last!r}"

    # Every city's heading travels with the stations beneath it.
    for c in cities:
        owning = [ch for ch in chunks if f"**{c}, India**" in ch]
        assert owning, f"{c} missing entirely"
        assert f"{c} Junction" in owning[0], f"{c} severed from its stations"


def test_sections_are_packed_up_to_chunk_size():
    text = "".join(f"\n## S{i}\n\nbody {i}\n" for i in range(6))
    packed = _sectioned(400).split_text(text)
    loose = _sectioned(40).split_text(text)
    # A generous budget merges sections; a tight one keeps them separate.
    assert len(packed) < len(loose)
    assert all(len(c) <= 400 for c in packed)


def test_oversized_section_repeats_its_heading_on_continuations():
    body = "\n".join(f"- entry number {i} with padding text" for i in range(60))
    text = f"## Big Section\n\n{body}\n"
    chunks = _sectioned(300).split_text(text)
    assert len(chunks) > 1, "expected the section to be split"
    assert all(
        c.startswith("## Big Section") for c in chunks
    ), "continuation chunks lost the heading they belong to"


def test_content_is_preserved_across_the_split():
    text = "".join(f"\n## City {i}\n\n- landmark {i}\n" for i in range(12))
    joined = " ".join(_sectioned(250).split_text(text))
    for i in range(12):
        assert f"City {i}" in joined and f"landmark {i}" in joined
