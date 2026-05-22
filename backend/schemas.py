from pydantic import BaseModel


class DashboardMetric(BaseModel):
    label: str
    value: str


class DashboardTable(BaseModel):
    title: str = ""
    headers: list[str] = []
    rows: list[list[str]] = []


class DashboardChart(BaseModel):
    title: str = ""
    labels: list[str] = []
    datasets: list[dict] = []


class DashboardLink(BaseModel):
    text: str = ""
    href: str = ""


class DashboardImage(BaseModel):
    src: str = ""
    alt: str = ""


class PageData(BaseModel):
    page_title: str = ""
    url: str = ""
    text: str = ""
    metrics: list[DashboardMetric] = []
    tables: list[DashboardTable] = []
    filters: list[str] = []
    charts: list[DashboardChart] = []
    links: list[DashboardLink] = []
    images: list[DashboardImage] = []
    meta: dict = {}
    user_name: str = ""
    # ── Dropdown options (e.g. B2B Users select) ─────────
    dropdowns: list[dict] = []          # [{label, options:[...]}]
    # ── Sidebar / nav links for LLM action suggestions ───
    nav_links: list[DashboardLink] = [] # [{text, href}]
    # ── Raw data fields ──────────────────────
    raw_html: str = ""                  # main content area HTML
    raw_json: list[dict] = []           # embedded <script> JSON + window globals
    local_storage: dict = {}            # localStorage key→value
    session_storage: dict = {}          # sessionStorage key→value


class HistoryMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    question: str
    page_data: PageData | None = None
    history: list[HistoryMessage] = []
    snapshots: list[dict] = []


class ActionRequest(BaseModel):
    question: str
    page_data: PageData | None = None


class SuggestionsRequest(BaseModel):
    page_data: PageData | None = None


class SnapshotRequest(BaseModel):
    url: str
    page_data: dict
