from datetime import UTC, date, datetime, timedelta


def recall_day(moment: datetime, utc_offset_minutes: int) -> date:
    """深夜に読み続けた分も、学ぶ人の朝 4 時までは前日に数える。"""
    return (moment.astimezone(UTC) + timedelta(minutes=utc_offset_minutes, hours=-4)).date()
