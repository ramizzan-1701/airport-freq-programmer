"""Frequencies the FAA gives no position for.

25 standalone TRACON facilities -- A11 Anchorage, A80 Atlanta, D10
Dallas and the rest -- carry no lat/lon on any of their FRQ.csv rows.
Checked across all 1,553 standalone facilities in the 2026-10-29 cycle:
for these there is nothing anywhere to fall back to.

They used to reach the API as `lat=None` against a `lat: float` model
and take the whole request down with them. A user picked California and
got "Query failed -- adjust filters and try again"; /api/generate failed
the same way one layer lower, in `_format_coordinate`, so they could not
export at all.

What hid it for so long is the preview's 500-row cut. Nationwide the
first positionless entry sits at index 2,599 and no EntryOut is ever
built for it, so the opening screen looks fine. Filter to one state and
it moves inside the cut -- 363 for CA, 144 for AK. TX's first landed at
498 and was pushed clear only by the custom entries that lead the list.
19 of the 63 states have at least one.

So the tests that matter are not "does CA work". They are: does a
positionless entry survive every layer, and does the 500-row cut have
anything to do with it.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET

import pytest
from fastapi.testclient import TestClient

from afp.export.xml_reader import XmlParseError, parse_memory_book_xml
from afp.export.xml_writer import build_xml
from afp.export.fta850l import FTA_850L
from afp.query import build_database
from afp.schema import Airport, Frequency, NormalizedData
from afp.selection import Entry, select_entries
from afp.web import create_app
from afp.web.state import LoadedCycle

from datetime import date


@pytest.fixture
def data() -> NormalizedData:
    """One ordinary airport, and a TRACON with no position anywhere.

    The TRACON's rows carry a serviced state and city -- which is how it
    reaches a state filter at all -- and no coordinates, exactly as real
    FRQ.csv rows for these facilities do.
    """
    return NormalizedData(
        airports=[
            Airport(id="AAA", name="A Field", city="LOS ANGELES", state="CA",
                    lat=34.0, lon=-118.0, public_use=True),
        ],
        frequencies=[
            Frequency(airport_id="AAA", freq_mhz=122.8, freq_category="CTAF"),
            Frequency(airport_id="SCT", freq_mhz=124.3, freq_category="TRACON",
                      state="CA", city="LOS ANGELES"),
            Frequency(airport_id="SCT", freq_mhz=125.5, freq_category="TRACON",
                      state="CA", city="LOS ANGELES"),
        ],
        ils=[],
    )


@pytest.fixture
def client(tmp_path, data) -> TestClient:
    app = create_app(cache_dir=tmp_path)
    app.state.afp_state.loaded = LoadedCycle(
        cycle_date=date(2026, 10, 29), data=data, conn=build_database(data)
    )
    return TestClient(app)


def entries_for(data: NormalizedData) -> list[Entry]:
    return select_entries(data, mode="smart", include_public=True, include_private=True)


# ---------- the position is absent, not invented ----------


def test_a_facility_with_no_position_anywhere_keeps_none(data):
    """Not 0.0. Zero is a real place in the Atlantic: it would export
    Atlanta Approach as sitting off the coast of Africa and sort first
    in anything that ranks memories by distance.
    """
    entries = entries_for(data)
    tracon = [e for e in entries if e.tag_name.startswith("SCT")]
    assert tracon, "the TRACON produced no entries at all"
    assert all(e.lat is None and e.lon is None for e in tracon)


def test_an_ordinary_airport_is_unaffected(data):
    airport = [e for e in entries_for(data) if e.tag_name.startswith("AAA")]
    assert airport and all(e.lat == 34.0 for e in airport)


def test_a_facility_takes_the_position_from_whichever_row_has_one(data):
    """The old code read freqs[0] blindly. A facility's rows are not all
    alike, so the first one having no position said nothing about the
    rest -- and that is the read that let a None through.
    """
    data.frequencies.append(
        Frequency(airport_id="NCT", freq_mhz=127.2, freq_category="TRACON",
                  state="CA", city="SAN JOSE")
    )
    data.frequencies.append(
        Frequency(airport_id="NCT", freq_mhz=128.6, freq_category="TRACON",
                  state="CA", city="SAN JOSE", lat=37.0, lon=-122.0)
    )
    located = [e for e in entries_for(data) if e.tag_name.startswith("NCT")]
    assert located and all(e.lat == 37.0 for e in located)


# ---------- the file says so ----------


def test_the_export_omits_the_coordinates_rather_than_the_entry(data):
    """The frequency is kept -- these are approach and departure, which
    is most of the reason to carry a radio -- and the file admits the
    position is unknown.
    """
    xml = build_xml(entries_for(data), FTA_850L)
    root = ET.fromstring(xml.decode("utf-8-sig"))

    by_tag = {
        g.findtext("TAG_NAME"): g.find("POSITION")
        for g in root.iter("MEMORY_BOOK_GROUP")
    }
    tracon = next(p for tag, p in by_tag.items() if tag.startswith("SCT"))
    airport = next(p for tag, p in by_tag.items() if tag.startswith("AAA"))

    assert tracon is not None, "<POSITION> should still be written"
    assert list(tracon) == [], "the block should carry no coordinates"
    assert airport.findtext("LAT"), "a positioned entry still gets its coordinates"
    assert airport.findtext("NS") == "N"


def test_the_hemisphere_goes_with_the_coordinate(data):
    """N with no latitude attached is not half a position, it is noise."""
    xml = build_xml(entries_for(data), FTA_850L)
    root = ET.fromstring(xml.decode("utf-8-sig"))
    blank = next(
        g.find("POSITION") for g in root.iter("MEMORY_BOOK_GROUP")
        if g.findtext("TAG_NAME").startswith("SCT")
    )
    assert blank.find("NS") is None and blank.find("EW") is None


# ---------- and we can read it back ----------


def test_the_app_can_read_its_own_export(data):
    """The risk this fix introduces. Importing a radio export is step 3
    of the workflow on the About screen, and the reader used to raise on
    a <POSITION> with no <LAT>.
    """
    xml = build_xml(entries_for(data), FTA_850L)
    back = parse_memory_book_xml(xml)

    tracon = [e for e in back if e.tag_name.startswith("SCT")]
    airport = [e for e in back if e.tag_name.startswith("AAA")]
    assert tracon and all(e.lat is None and e.lon is None for e in tracon)
    assert airport and airport[0].lat == pytest.approx(34.0, abs=1e-4)


def test_a_malformed_coordinate_is_still_an_error():
    """Absent and wrong stay different. A <LAT> that is present and
    unparseable is a file going wrong, not a position never known.
    """
    xml = b"""<?xml version="1.0" encoding="utf-8"?>
    <FILE><MEMORY_BOOK><MEMORY_BOOK_GROUP>
      <TAG_NAME>X</TAG_NAME><FREQUENCY>121.500</FREQUENCY><GROUP>A</GROUP>
      <POSITION><LAT>not-a-coordinate</LAT><NS>N</NS><LON>0</LON><EW>E</EW></POSITION>
      <SCAN_MEMORY>Off</SCAN_MEMORY><SHIFT>Off</SHIFT>
    </MEMORY_BOOK_GROUP></MEMORY_BOOK></FILE>"""
    with pytest.raises(XmlParseError):
        parse_memory_book_xml(xml)


# ---------- through the API ----------


def test_the_reported_bug_a_state_filter_returns_200(client):
    body = {"states": ["CA"], "cities": [], "freq_categories": [], "radius_filters": [],
            "include_public": True, "include_private": False, "mode": "smart"}
    res = client.post("/api/query", json=body)
    assert res.status_code == 200, res.text

    rows = res.json()["entries"]
    tracon = [r for r in rows if r["tag_name"].startswith("SCT")]
    assert tracon, "the positionless rows vanished from the preview"
    assert tracon[0]["lat"] is None


def test_generate_succeeds_too(client):
    """It failed one layer deeper than the preview, in
    _format_coordinate, so a green query said nothing about the export.
    """
    body = {"states": ["CA"], "cities": [], "freq_categories": [], "radius_filters": [],
            "include_public": True, "include_private": False, "mode": "smart"}
    res = client.post("/api/generate", json=body)
    assert res.status_code == 200, res.text
    assert b"SCT" in res.content


def test_the_preview_cut_has_nothing_to_do_with_it(client, monkeypatch):
    """What hid this for so long. The failure only showed when a
    positionless entry fell inside the 500-row preview cut, so it looked
    like a problem with California rather than with the row.

    Pinning it at 1 proves the handling does not depend on where the row
    lands -- the next time the cap or the sort order moves, this cannot
    come back.
    """
    monkeypatch.setattr("afp.web.app.MAX_DISPLAYED_ENTRIES", 1)
    body = {"states": ["CA"], "cities": [], "freq_categories": [], "radius_filters": [],
            "include_public": True, "include_private": False, "mode": "smart"}
    assert client.post("/api/query", json=body).status_code == 200


def test_such_a_row_can_be_copied_into_a_custom_group(client):
    """CopyEntriesIn reuses EntryOut, so a row with no position has to
    survive the trip back out as well as in.
    """
    body = {"states": ["CA"], "cities": [], "freq_categories": [], "radius_filters": [],
            "include_public": True, "include_private": False, "mode": "smart"}
    row = next(r for r in client.post("/api/query", json=body).json()["entries"]
               if r["tag_name"].startswith("SCT"))

    res = client.post("/api/groups/copy", json={"slot": 0, "entries": [row]})
    assert res.status_code == 200, res.text

    held = client.get("/api/custom-entries").json()["entries"]
    copied = [e for e in held if e["tag_name"].startswith("SCT")]
    assert copied and copied[0]["lat"] is None
