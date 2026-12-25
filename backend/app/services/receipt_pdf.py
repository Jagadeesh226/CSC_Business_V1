"""Draw a receipt as an A5 PDF (half an A4 sheet).

Everything printed comes from the receipt's frozen snapshot, so a reprint
shows exactly what the customer was first given. The top holds only the
shop's name (owner request, 25 Dec 2026). Every copy looks the same: how
often a receipt was printed is counted and audited, not printed (owner
request, 25 Dec 2026). A cancelled receipt says CANCELLED with the reason
under the name, where nobody can miss it. No identity numbers are printed;
the phone is printed as frozen in the snapshot (in full since 12 Dec 2026,
owner decision).

The colours stay readable on a black-and-white printer.

Fonts: the built-in Helvetica covers English (Latin-1). For names in other
scripts set RECEIPT_FONT_PATH to a Unicode TTF; without it, characters the
font cannot print are shown as "?" rather than failing the print.
"""

import logging
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from fpdf import FPDF

from app.core.config import get_settings
from app.core.money_words import rupees_in_words
from app.repositories.readiness_repository import BUSINESS_TIMEZONE
from app.schemas.receipt import ReceiptSnapshot

log = logging.getLogger("app.receipts")

GREEN = (31, 95, 88)
PALE = (232, 241, 239)
INK = (28, 32, 31)
GREY = (98, 106, 104)
LINE = (190, 202, 199)
RED = (170, 32, 32)

LINE_HEIGHT = 5.2
# A short list of fees still gives a full table, as on a printed form.
MIN_FEES_HEIGHT = 32
FOOTER = (
    "This is a computer-generated receipt for the payment above. "
    "It is not a tax invoice."
)

# Labels of receipts issued before 13 Dec 2026, whose snapshot has no
# label of its own: a reprint shows what the customer was first given.
# Newer snapshots carry their label (app.schemas.fee.FEE_TYPE_LABELS).
LEGACY_FEE_LABELS = {
    "service": "Service charge",
    "third_party": "Third-party fee",
    "department": "Department fee",
    "expense": "Expense",
}
METHOD_LABELS = {
    "cash": "Cash",
    "upi": "UPI",
    "card": "Card",
    "bank_transfer": "Bank transfer",
    "cheque": "Cheque",
    "other": "Other",
}


def _rs(value: Decimal) -> str:
    return f"Rs. {value:,.2f}"


def _local_date(moment: datetime) -> str:
    return moment.astimezone(ZoneInfo(BUSINESS_TIMEZONE)).strftime("%d-%m-%Y")


class _Receipt(FPDF):
    def __init__(self, font_path: str, header_note: str) -> None:
        super().__init__(format=(148, 210), unit="mm")  # A5
        self.set_margins(12, 12, 12)
        self.set_auto_page_break(auto=True, margin=16)
        self.c_margin = 0  # text lines up with the rules and the table
        self._header_note = header_note
        self._unicode = False
        self._family = "Helvetica"
        if font_path:
            try:
                self.add_font("Receipt", "", font_path)
                self.add_font("Receipt", "B", font_path)
                self._family = "Receipt"
                self._unicode = True
            except (OSError, RuntimeError) as exc:
                # A wrong RECEIPT_FONT_PATH must not stop printing.
                log.warning(
                    "Receipt font could not be loaded (%s); using Helvetica.",
                    type(exc).__name__,
                )

    def header(self) -> None:
        # Pages after the first repeat the receipt number and any mark.
        if self.page_no() > 1:
            self.use(8, bold=True, color=GREY)
            self.cell(self.epw, 5, self.safe(self._header_note), align="C")
            self.ln(8)

    def footer(self) -> None:
        self.set_y(-14)
        self.set_draw_color(*LINE)
        self.set_line_width(0.2)
        self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
        self.ln(2)
        self.use(7, color=GREY)
        self.cell(self.epw, 4, FOOTER, align="C")

    def safe(self, value: object) -> str:
        s = "" if value is None else str(value)
        return s if self._unicode else s.encode("latin-1", "replace").decode("latin-1")

    def use(
        self, size: float, bold: bool = False, color: tuple[int, int, int] = INK
    ) -> None:
        self.set_font(self._family, "B" if bold else "", size)
        self.set_text_color(*color)

    def height_of(self, width: float, text: str, line: float = LINE_HEIGHT) -> float:
        """How tall a text is in the font in use, once it is wrapped."""
        lines = self.multi_cell(width, line, text, dry_run=True, output="LINES")
        return len(lines) * line

    def text_at(
        self, x: float, y: float, width: float, text: str, align: str = "L"
    ) -> float:
        """Write a wrapped text at a place; returns where it ends."""
        height = self.height_of(width, text)
        self.set_xy(x, y)
        self.multi_cell(width, LINE_HEIGHT, text, align=align)
        return y + height

    def make_room(self, height: float) -> bool:
        """Start a new page when a block does not fit; True if it did."""
        if self.get_y() + height <= self.page_break_trigger:
            return False
        self.add_page()
        return True


def _title(pdf: _Receipt, name: str, cancelled_reason: str | None) -> None:
    """The shop's name, alone; under it only that a receipt is cancelled."""
    name = pdf.safe(name)
    size = 26.0
    pdf.use(size, bold=True, color=GREEN)
    while size > 12 and pdf.get_string_width(name) > pdf.epw:
        size -= 1
        pdf.use(size, bold=True, color=GREEN)
    pdf.cell(pdf.epw, 12, name, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    pdf.set_draw_color(*GREEN)
    y = pdf.get_y()
    pdf.set_line_width(0.9)
    pdf.line(pdf.l_margin, y, pdf.l_margin + pdf.epw, y)
    pdf.set_line_width(0.2)
    pdf.line(pdf.l_margin, y + 1.3, pdf.l_margin + pdf.epw, y + 1.3)
    pdf.ln(5)
    if cancelled_reason is None:
        return
    pdf.set_draw_color(*RED)
    pdf.set_line_width(0.5)
    pdf.use(13, bold=True, color=RED)
    pdf.cell(
        pdf.epw, 8, "CANCELLED", border=1, align="C", new_x="LMARGIN", new_y="NEXT"
    )
    if len(cancelled_reason) > 300:
        cancelled_reason = cancelled_reason[:297] + "..."
    pdf.ln(1)
    pdf.use(8.5)
    pdf.multi_cell(
        pdf.epw,
        4.5,
        pdf.safe(f"Reason: {cancelled_reason}"),
        align="C",
        new_x="LMARGIN",
        new_y="NEXT",
    )
    pdf.ln(3)


def _details(pdf: _Receipt, left: list, right: list) -> None:
    """Who paid and for what on the left; the number and date on the right."""
    top = pdf.get_y()
    ends = []
    half = pdf.epw * 0.56
    for x, label_width, width, rows in (
        (pdf.l_margin, 20, half - 4, left),
        (pdf.l_margin + half, 21, pdf.epw - half, right),
    ):
        y = top
        for label, value in rows:
            pdf.use(9, color=GREY)
            pdf.text_at(x, y, label_width, label)
            pdf.use(10 if len(value) <= 60 else 8.5, bold=True)
            y = pdf.text_at(x + label_width, y, width - label_width, pdf.safe(value))
            y += 1.3
        ends.append(y)
    pdf.set_xy(pdf.l_margin, max(ends) + 3)


class _Table:
    """The fees, with a heading that comes back on every page."""

    PAD = 3
    GAP = 1.6
    FEE_AMOUNT = 32  # wide enough for a crore, at each size
    TOTAL_AMOUNT = 40

    def __init__(self, pdf: _Receipt) -> None:
        self.pdf = pdf
        self.heading()

    def heading(self) -> None:
        pdf = self.pdf
        pdf.set_fill_color(*GREEN)
        y = pdf.get_y()
        pdf.rect(pdf.l_margin, y, pdf.epw, 8, style="F")
        self._pair("Particulars", "Amount", y + 1.4, 9.5, True, (255, 255, 255))
        pdf.set_xy(pdf.l_margin, y + 8)

    def _pair(self, left, right, y, size, bold, color, x=None) -> None:
        pdf = self.pdf
        amount_width = self.FEE_AMOUNT if x is None else self.TOTAL_AMOUNT
        x = pdf.l_margin if x is None else x
        amount = pdf.l_margin + pdf.epw - self.PAD - amount_width
        pdf.use(size, bold, color)
        pdf.text_at(x + self.PAD, y, amount - x - self.PAD - 2, left)
        pdf.text_at(amount, y, amount_width, right, align="R")

    def _sides(self, y: float, height: float) -> None:
        pdf = self.pdf
        pdf.set_draw_color(*LINE)
        pdf.set_line_width(0.2)
        for x in (pdf.l_margin, pdf.l_margin + pdf.epw):
            pdf.line(x, y, x, y + height)

    def fee(self, label: str, amount: str) -> None:
        pdf = self.pdf
        label = pdf.safe(label)
        pdf.use(9.5)
        width = pdf.epw - self.FEE_AMOUNT - 2 * self.PAD - 2
        height = pdf.height_of(width, label) + 2 * self.GAP
        if pdf.make_room(height):
            self.heading()
        y = pdf.get_y()
        self._pair(label, amount, y + self.GAP, 9.5, False, INK)
        self._sides(y, height)
        pdf.line(pdf.l_margin, y + height, pdf.l_margin + pdf.epw, y + height)
        pdf.set_xy(pdf.l_margin, y + height)

    def fill(self, height: float) -> None:
        """The empty rest of a short table."""
        pdf = self.pdf
        y = pdf.get_y()
        self._sides(y, height)
        pdf.line(pdf.l_margin, y + height, pdf.l_margin + pdf.epw, y + height)
        pdf.set_xy(pdf.l_margin, y + height)

    def total(self, label: str, amount: str, *, strong: bool = False) -> None:
        pdf = self.pdf
        y, height = pdf.get_y(), 9 if strong else 7
        x = pdf.l_margin + pdf.epw * 0.34
        if strong:
            pdf.set_fill_color(*PALE)
            pdf.rect(x, y, pdf.l_margin + pdf.epw - x, height, style="F")
        self._pair(
            label,
            amount,
            y + (height - LINE_HEIGHT) / 2,
            11 if strong else 9.5,
            strong,
            GREEN if strong else INK,
            x,
        )
        pdf.set_xy(pdf.l_margin, y + height)


def render(
    *,
    receipt_number: str,
    issued_at: datetime,
    snapshot: ReceiptSnapshot,
    cancelled_reason: str | None,
) -> bytes:
    settings = get_settings()
    note = f"Receipt {receipt_number}"
    if cancelled_reason is not None:
        note += " - CANCELLED"
    pdf = _Receipt(settings.receipt_font_path, note)
    pdf.set_title(f"Receipt {receipt_number}")
    pdf.set_creator("CSC Business CRM")
    pdf.add_page()
    _title(pdf, settings.receipt_heading, cancelled_reason)

    job, customer = snapshot.job, snapshot.customer
    _details(
        pdf,
        [
            ("Customer", customer.name),
            ("Phone", customer.phone or "-"),
            ("Service", job.service_name or job.title),
        ],
        [("Receipt no.", receipt_number), ("Date", _local_date(issued_at))],
    )

    table = _Table(pdf)
    start, page = pdf.get_y(), pdf.page_no()
    for fee in snapshot.fees:
        type_label = fee.label or LEGACY_FEE_LABELS.get(fee.fee_type, fee.fee_type)
        label = f"{type_label}: {fee.description}" if fee.description else type_label
        table.fee(label, _rs(fee.amount))

    # The totals, the words and the signature stay together.
    words = pdf.safe(rupees_in_words(snapshot.amount))
    method = METHOD_LABELS.get(snapshot.method, snapshot.method)
    if snapshot.reference_number:
        method += f" (ref. {snapshot.reference_number})"
    method = pdf.safe(method)
    received_by = pdf.safe(snapshot.received_by)
    sign_width = pdf.epw * 0.4
    pdf.use(9.5, bold=True)
    ending = (
        (54 if snapshot.paid_before else 47)
        + pdf.height_of(pdf.epw - 20, words)
        + pdf.height_of(pdf.epw - 20, method)
        + pdf.height_of(sign_width, received_by)
    )
    if pdf.page_no() == page:
        rest = MIN_FEES_HEIGHT - (pdf.get_y() - start)
        room = pdf.page_break_trigger - pdf.get_y() - ending
        if min(rest, room) > 2:
            table.fill(min(rest, room))
    pdf.make_room(ending)
    pdf.ln(1.5)
    table.total("Total fees", _rs(snapshot.fees_total))
    if snapshot.paid_before:
        table.total("Paid earlier", _rs(snapshot.paid_before))
    table.total("Amount received", _rs(snapshot.amount), strong=True)
    table.total("Balance due", _rs(snapshot.balance_after))

    y = pdf.get_y() + 4
    for label, value in (("In words", words), ("Paid by", method)):
        pdf.use(9, color=GREY)
        pdf.text_at(pdf.l_margin, y, 20, label)
        pdf.use(9.5, bold=True)
        y = pdf.text_at(pdf.l_margin + 20, y, pdf.epw - 20, value) + 1.3

    # Who took the money, where a signature goes
    y += 9
    x = pdf.l_margin + pdf.epw - sign_width
    pdf.use(9.5, bold=True)
    y = pdf.text_at(x, y, sign_width, received_by, align="C") + 0.8
    pdf.set_draw_color(*INK)
    pdf.set_line_width(0.2)
    pdf.line(x, y, x + sign_width, y)
    pdf.use(8.5, color=GREY)
    pdf.text_at(x, y + 0.8, sign_width, "Received by", align="C")
    return bytes(pdf.output())
