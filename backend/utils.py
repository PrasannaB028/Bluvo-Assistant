def fmt_metric(label: str, value: str) -> str:
    return f"  {label}: {value}"


def fmt_table_row(cells: list[str]) -> str:
    return " | ".join(str(c) for c in cells)
