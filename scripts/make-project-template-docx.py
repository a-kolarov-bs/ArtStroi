#!/usr/bin/env python3
"""Генерира Word шаблона за описание на нов проект (АРТСТРОЙ ООД).

Офисът копира шаблона в папката на обекта в Google Drive и го попълва;
scripts/sync-drive.mjs го чете по етикетите в лявата колона (LABELS там) и
пренебрегва сивия примерен текст (HINT там). Затова всеки етикет и всяка
подсказка тук трябва да минават през парсера: tests/sync-drive.test.mjs
чете docs/drive-shablon-proekt.docx и попълнения пример
tests/fixtures/shablon-popalnen.docx. Текстът казва само това, което кодът
наистина прави (docs/drive-sync.md).

    python3 scripts/make-project-template-docx.py [изход.docx]
        празен шаблон (по подразбиране docs/drive-shablon-proekt.docx)
    python3 scripts/make-project-template-docx.py --primer изход.docx
        същият шаблон, попълнен с примерни стойности (за теста)

Иска python-docx (във venv, не системно): python3 -m venv v && v/bin/pip install python-docx
"""

import sys
from pathlib import Path

from docx import Document
from docx.shared import Pt, RGBColor, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

BRAND = RGBColor(0xBA, 0x2D, 0x20)
INK = RGBColor(0x1A, 0x1F, 0x26)
GRAY = RGBColor(0x6B, 0x72, 0x80)

doc = Document()

# ── page + base style ──────────────────────────────────────────────
for section in doc.sections:
    section.top_margin = Cm(2)
    section.bottom_margin = Cm(2)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.2)

normal = doc.styles["Normal"]
normal.font.name = "Calibri"
normal.font.size = Pt(11)
normal.font.color.rgb = INK


def heading(text, size=14, color=BRAND, space_before=14):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(space_before)
    p.paragraph_format.space_after = Pt(4)
    r = p.add_run(text)
    r.bold = True
    r.font.size = Pt(size)
    r.font.color.rgb = color
    return p


def note(text, size=9):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(6)
    r = p.add_run(text)
    r.italic = True
    r.font.size = Pt(size)
    r.font.color.rgb = GRAY
    return p


def set_cell_bg(cell, hex_color):
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:fill"), hex_color)
    cell._tc.get_or_add_tcPr().append(shd)


args = sys.argv[1:]
PRIMER = "--primer" in args
args = [a for a in args if a != "--primer"]
OUT = Path(args[0]) if args else Path(__file__).resolve().parent.parent / "docs" / "drive-shablon-proekt.docx"

# Example values for --primer (the test checks that each one comes back).
SAMPLE = {
    "Заглавие на проекта": "Жилищна сграда с подземен паркинг",
    "Подзаглавие": "Четириетажна сграда с 12 апартамента в кв. Устово",
    "Локация / адрес": "гр. Смолян, кв. Устово",
    "Възложител": "Примерна фирма ЕООД",
    "Част (обхват на работата)": "Груб строеж, фасада, покрив",
    "Категория": "Хотели",
    "Година на завършване": "2025",
    "Статус": "завършен",
    "РЗП (м²)": "2 400",
    "Срок на изпълнение (месеци)": "16",
    "Друг показател — име и стойност": "паркоместа: 14",
    "Акт 16 (месец и година)": "декември 2025",
    "Гаранция (до година)": "до 2035",
    "Разрешение за строеж №": "№ 45/2023 г.",
    "Уебсайт на възложителя": "https://example.com",
    "Показване на начална страница": "да",
}
SAMPLE_TEXT = "Четириетажна сграда с 12 апартамента, изпълнена от груб строеж до Акт 16."


def field_table(rows, label_width=Cm(5.5)):
    """rows: list of (label, hint) — hint goes in the value cell in gray italic
    (with --primer: the sample value in black)."""
    t = doc.add_table(rows=len(rows), cols=2)
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.LEFT
    used = set()
    for i, (label, hint) in enumerate(rows):
        lc, vc = t.rows[i].cells
        lc.width = label_width
        vc.width = Cm(11)
        set_cell_bg(lc, "F7F7F5")
        lr = lc.paragraphs[0].add_run(label)
        lr.bold = True
        lr.font.size = Pt(10.5)
        sample = SAMPLE.get(label) if PRIMER and label not in used else None
        used.add(label)
        vr = vc.paragraphs[0].add_run(sample or hint)
        vr.font.size = Pt(10)
        if not sample:
            vr.italic = True
            vr.font.color.rgb = GRAY
    return t


# ── header ─────────────────────────────────────────────────────────
title = doc.add_paragraph()
r = title.add_run("АРТСТРОЙ ООД")
r.bold = True
r.font.size = Pt(22)
r.font.color.rgb = BRAND

sub = doc.add_paragraph()
r = sub.add_run("ШАБЛОН ЗА НОВ ПРОЕКТ — описание на обекта за уебсайта")
r.bold = True
r.font.size = Pt(12)
r.font.color.rgb = INK

note(
    "Попълнете дясната колона: изтрийте сивия примерен текст и напишете своя. "
    "Всички полета са по желание: празното не се показва на сайта. "
    "Не променяйте имената на полетата в лявата колона и заглавията на секциите: "
    "по тях сайтът разпознава данните."
)
note(
    "Внимание: обектът излиза на сайта сам, без преглед, на следващата сутрин. "
    "Текстът се показва точно както е написан, никой не го редактира. "
    "Пишете го готов за клиента и не копирайте описанието от предишен обект."
)

# ── 1. основна информация ─────────────────────────────────────────
heading("1. ОСНОВНА ИНФОРМАЦИЯ")
field_table([
    ("Заглавие на проекта",
     "напр. „Жилищна сграда с подземен паркинг“ (празно: заглавието е името на папката)"),
    ("Подзаглавие",
     "напр. „Четириетажна сграда с 12 апартамента в кв. Устово“ — един ред под заглавието, "
     "до 80 знака (по-дългото се съкращава)"),
    ("Локация / адрес",
     "напр. „гр. Смолян, кв. Устово“ (по нея се показва картата)"),
    ("Възложител",
     "напр. „Община Смолян“ или „Частно лице“"),
    ("Част (обхват на работата)",
     "напр. „Груб строеж, ВиК, Ел, довършителни работи“"),
    ("Категория",
     "изберете една: Жилищни сгради / Хотели и туризъм / Обществени сгради / "
     "Инфраструктура / Паркове и детски площадки (стига и първата дума: „Хотели“, „Паркове“). "
     "Празно: сайтът я избира сам по името на папката и корицата."),
    ("Година на завършване",
     "напр. „2025“"),
    ("Статус",
     "„завършен“ или „в строеж“"),
])

# ── 2. описание ────────────────────────────────────────────────────
heading("2. ОПИСАНИЕ")
note(
    "Свободен текст, 3–8 изречения, под този ред. Какво представлява обектът, какво "
    "е изпълнил АРТСТРОЙ, особености на терена и конструкцията, материали. "
    "Излиза на сайта дословно; първите изречения са и текстът под заглавието в Google."
)
p = doc.add_paragraph()
r = p.add_run(
    "Пример: Четириетажна жилищна сграда с РЗП 2 400 м², изпълнена от груб строеж "
    "до Акт 16 за 16 месеца. Монолитна стоманобетонна конструкция, окачена "
    "вентилируема фасада, подово отопление с термопомпа."
)
r.italic = True
r.font.size = Pt(10)
r.font.color.rgb = GRAY
if PRIMER:
    doc.add_paragraph(SAMPLE_TEXT)
else:
    doc.add_paragraph()  # празен ред за писане
    doc.add_paragraph()

# ── 3. технически показатели ──────────────────────────────────────
heading("3. ТЕХНИЧЕСКИ ПОКАЗАТЕЛИ")
note(
    "Големите числа на страницата на проекта („Протокол“). Показват се до 4; "
    "празните редове оставете празни."
)
field_table([
    ("РЗП (м²)", "напр. „2 400“"),
    ("Срок на изпълнение (месеци)", "напр. „16“"),
    ("Друг показател — име и стойност", "напр. „стаи: 32“ или „паркоместа: 14“"),
    ("Друг показател — име и стойност", "напр. „дължина: 1,2 км“"),
])

heading("4. ДОКУМЕНТИ И ГАРАНЦИИ", size=14)
note("Показват се като документални референции под техническите показатели.")
field_table([
    ("Акт 16 (месец и година)", "напр. „декември 2025“"),
    ("Гаранция (до година)", "напр. „до 2035“"),
    ("Разрешение за строеж №", "по желание, напр. „№ 45/2023 г.“"),
])

# ── 5. допълнителна информация ────────────────────────────────────
heading("5. ДОПЪЛНИТЕЛНА ИНФОРМАЦИЯ (по желание)")
field_table([
    ("Уебсайт на възложителя", "напр. „https://www.smolyan.bg“"),
    ("Показване на начална страница", "„да“ — само за най-представителните проекти"),
])

# ── 6. снимки ──────────────────────────────────────────────────────
heading("6. СНИМКИ — правила за папката")
rules = [
    "Една папка в Google Drive = един обект. Снимките и този файл са направо в нея, не в подпапка "
    "(снимки в подпапка не се вземат).",
    "Името на папката: „Град, обект“, напр. „Смолян, Жилищна сграда Устово“, без дати. "
    "Ако описанието няма заглавие, името на папката е заглавието на сайта.",
    "Ред на страницата с проекти: номер с точка в началото на името на папката, напр. "
    "„1. Смолян, Жилищна сграда Устово“. Номерираните обекти са най-отгоре по номера; "
    "номерът не се показва на сайта. Пренареждане: само сменете номера.",
    "Поне 2 снимки: без тях обектът чака. Препоръчително: 6–12.",
    "Всякакви снимки от телефона в оригинален размер (HEIC от iPhone, JPG, PNG); не ги смалявайте. "
    "Видео от телефона (MP4, MOV) излиза в галерията след снимките.",
    "Корицата е снимката с име „корица“ (напр. „корица.jpg“). Без такава корица е първата снимка по име; "
    "щом обектът излезе, корицата се сменя само с файл „корица“.",
    "Галерията е подредена по името на файла; не е нужно да преименувате снимките.",
    "Без колажи, без лога и дати върху снимката, без размазани кадри.",
]
for rule in rules:
    p = doc.add_paragraph(style="List Bullet")
    r = p.add_run(rule)
    r.font.size = Pt(10.5)

heading("Структура на папката на проекта", size=11, color=INK, space_before=10)
p = doc.add_paragraph()
r = p.add_run(
    "Проекти/\n"
    "└── 1. Смолян, Жилищна сграда Устово/\n"
    "    ├── opisanie.docx      ← този файл, попълнен\n"
    "    ├── корица.jpg\n"
    "    ├── IMG_0001.HEIC\n"
    "    └── IMG_0002.HEIC"
)
r.font.name = "Courier New"
r.font.size = Pt(9.5)
r.font.color.rgb = GRAY

# ── footer note ────────────────────────────────────────────────────
doc.add_paragraph()
note(
    "Запазете попълнения файл в папката на проекта (един файл с описание на папка). "
    "Новите обекти и снимки излизат на сайта сами всяка сутрин. "
    "Поправка в описанието се отразява на следващата сутрин; номерът и адресът на страницата не се сменят.",
    size=9.5,
)

OUT.parent.mkdir(parents=True, exist_ok=True)
doc.save(OUT)
print(f"OK: {OUT}")
