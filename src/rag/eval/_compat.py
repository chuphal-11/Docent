"""Compatibility shim for importing RAGAS.

RAGAS 0.4.x imports ``langchain_community.chat_models.vertexai`` at module load
time, but that path was removed in langchain-community 0.4+. We never use Vertex
AI, so we register a lightweight stub before RAGAS is imported. Import this
module (``import rag.eval._compat``) before importing anything from ``ragas``.
"""

import sys
import types

_MODULE = "langchain_community.chat_models.vertexai"

if _MODULE not in sys.modules:
    try:  # if the real module exists (older langchain), leave it alone
        __import__(_MODULE)
    except ModuleNotFoundError:
        stub = types.ModuleType(_MODULE)
        stub.ChatVertexAI = object  # placeholder; never instantiated
        sys.modules[_MODULE] = stub
