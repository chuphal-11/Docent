"""Query expansion for retrieval (no models, no network)."""

from rag.query import expand, strip_synthetic_prefix


def test_expansion_adds_terms_without_removing_the_original():
    out = expand("What documents are required for a Home Loan?")
    assert "Home Loan" in out  # original wording survives verbatim
    assert "house" in out


def test_home_and_house_are_bridged_both_ways():
    assert "house" in expand("What documents are required for a Home Loan?")
    assert "home" in expand("Tell me about the House Loan interest rate")


def test_synonym_not_duplicated_when_both_present():
    out = expand("home vs house loan")
    assert out.lower().count("house") == 1


def test_unrelated_question_is_left_alone():
    q = "Where is the ZX Bank ATM in the Orion Mall?"
    assert expand(q) == q


def test_synthetic_benchmark_prefix_is_stripped():
    assert strip_synthetic_prefix(
        "Stress Test Query: List all ZX Bank ATMs in Chennai"
    ) == "List all ZX Bank ATMs in Chennai"
    assert strip_synthetic_prefix(
        "Abbreviation Query: 'How to setup SI?'"
    ) == "How to setup SI?"


def test_ordinary_question_with_a_colon_is_preserved():
    q = "What is the limit: daily or monthly?"
    assert strip_synthetic_prefix(q) == q


def test_stripping_never_empties_the_question():
    assert strip_synthetic_prefix("Stress Test Query:") == "Stress Test Query:"


def test_rewrites_are_off_by_default_for_the_app():
    from rag.config import Settings
    from rag.query import rewrite_for_retrieval

    q = "Stress Test Query: What documents are required for a Home Loan?"
    assert rewrite_for_retrieval(q, Settings(_env_file=None)) == q


def test_rewrites_apply_when_the_eval_flag_is_on():
    from rag.config import Settings
    from rag.query import rewrite_for_retrieval

    settings = Settings(_env_file=None, EVAL_QUERY_REWRITES=True)
    out = rewrite_for_retrieval("Stress Test Query: Home Loan documents?", settings)
    assert out.startswith("Home Loan documents?")
    assert "house" in out
