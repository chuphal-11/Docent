"""Assemble the ParentDocumentRetriever from its components."""

from langchain_classic.retrievers import ParentDocumentRetriever
from langchain_chroma import Chroma
from langchain_core.stores import BaseStore
from langchain_text_splitters import RecursiveCharacterTextSplitter


def build_retriever(
    vectorstore: Chroma,
    docstore: BaseStore,
    parent_splitter: RecursiveCharacterTextSplitter,
    child_splitter: RecursiveCharacterTextSplitter,
    k: int,
) -> ParentDocumentRetriever:
    return ParentDocumentRetriever(
        vectorstore=vectorstore,
        docstore=docstore,
        child_splitter=child_splitter,
        parent_splitter=parent_splitter,
        search_kwargs={"k": k},
    )
