#!/usr/bin/env python3
"""
KeretAja End-to-End Verification Suite (Playwright + Google Chrome).
Runs against a temporary local Node server on http://127.0.0.1:8080 and cleans up
both the server process and runtime test reports on exit.
"""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

from playwright.sync_api import BrowserContext, Page, sync_playwright

ROOT_DIR = Path(__file__).resolve().parents[2]
SCRATCH_DIR = ROOT_DIR / "scratch"
REPORTS_RUNTIME_PATH = ROOT_DIR / "data" / "runtime" / "reports.json"
TMP_REPORTS_FALLBACK = Path("/tmp/keretaja-reports.json")
BASE_URL = "http://localhost:8080"
HEALTH_URL = "http://localhost:8080/api/v1/health"
CHROME_PATH = "/usr/bin/google-chrome"

CHROME_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--no-sandbox",
]

TECH_LEAK_RE = re.compile(
    r"\b(MapLibre|OSRM|Photon|IndexedDB|Express\.js|Vercel|React)\b"
)


def cleanup_runtime_reports() -> None:
    for p in (REPORTS_RUNTIME_PATH, TMP_REPORTS_FALLBACK):
        try:
            if p.exists():
                p.unlink()
        except OSError:
            pass


def wait_for_health(timeout_sec: float = 20.0) -> None:
    deadline = time.time() + timeout_sec
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(HEALTH_URL, timeout=2.0) as resp:
                if resp.status == 200:
                    return
        except Exception as exc:
            last_err = exc
        time.sleep(0.25)
    raise RuntimeError(f"Server did not become healthy within {timeout_sec}s: {last_err}")


def http_json(
    method: str,
    url: str,
    body: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json", **(extra_headers or {})}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8")
        try:
            parsed = json.loads(raw) if raw else {}
        except Exception:
            parsed = {"raw": raw}
        return err.code, parsed


def attach_error_listeners(
    page: Page,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> None:
    def on_pageerror(err: Exception) -> None:
        page_errors.append(f"{page.url}: {err}")

    def on_response(resp: Any) -> None:
        if allow_offline_flag.get("offline", False):
            return
        try:
            if resp.status >= 500:
                http_5xx.append(f"{resp.status} {resp.url}")
        except Exception:
            pass

    page.on("pageerror", on_pageerror)
    page.on("response", on_response)


def assert_single_h1_and_no_overflow(page: Page, label: str) -> None:
    metrics = page.evaluate(
        """() => {
            const h1s = Array.from(document.querySelectorAll('h1'));
            const scrollW = document.documentElement.scrollWidth;
            const clientW = document.documentElement.clientWidth;
            const bodyText = document.body ? document.body.innerText : '';
            return {
                h1Count: h1s.length,
                h1Texts: h1s.map(h => h.textContent?.trim() || ''),
                scrollW,
                clientW,
                bodyText,
            };
        }"""
    )
    assert metrics["h1Count"] == 1, (
        f"[{label}] Expected exactly 1 <h1>, got {metrics['h1Count']}: {metrics['h1Texts']}"
    )
    assert metrics["scrollW"] <= metrics["clientW"] + 1, (
        f"[{label}] Horizontal overflow detected: scrollWidth={metrics['scrollW']} > clientWidth={metrics['clientW']}"
    )
    leak = TECH_LEAK_RE.search(metrics["bodyText"])
    assert leak is None, (
        f"[{label}] Tech-stack leakage found in visible text: '{leak.group(0)}'"
    )


def run_t1_responsive_integrity(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    # Mobile 390x844
    m_ctx = browser.new_context(viewport={"width": 390, "height": 844})
    m_page = m_ctx.new_page()
    attach_error_listeners(m_page, page_errors, http_5xx, allow_offline_flag)
    try:
        m_page.goto(BASE_URL, wait_until="networkidle")
        title = m_page.title()
        assert "KeretAja" in title, f"Expected title to contain 'KeretAja', got '{title}'"

        assert m_page.locator(".bottom-nav").is_visible(), ".bottom-nav must be visible on mobile"
        assert m_page.locator(".side-rail").count() == 0, ".side-rail must not be rendered on mobile"

        # Check all 4 tabs on mobile for single h1, no horizontal overflow, no tech leakage
        for tab_name, nav_id in [
            ("mobile-plan", "nav-plan"),
            ("mobile-map", "nav-map"),
            ("mobile-schedule", "nav-schedule"),
            ("mobile-info", "nav-info"),
        ]:
            m_page.locator(f".bottom-nav [data-testid='{nav_id}']").click()
            m_page.wait_for_timeout(350)
            assert_single_h1_and_no_overflow(m_page, tab_name)
    finally:
        m_ctx.close()

    # Desktop 1440x900
    d_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    d_page = d_ctx.new_page()
    attach_error_listeners(d_page, page_errors, http_5xx, allow_offline_flag)
    try:
        d_page.goto(BASE_URL, wait_until="networkidle")
        assert d_page.locator(".side-rail").is_visible(), ".side-rail must be visible on desktop"
        assert d_page.locator(".split-map").is_visible(), ".split-map pane must be visible on desktop"
        assert d_page.locator(".bottom-nav").count() == 0 or not d_page.locator(".bottom-nav").is_visible(), (
            ".bottom-nav must be hidden on desktop"
        )
        assert_single_h1_and_no_overflow(d_page, "desktop-plan")
    finally:
        d_ctx.close()

    return "Title OK, single <h1> across views, no overflow (390x844 & 1440x900), navs/split-pane OK, 0 tech leaks"


def run_t2_backward_planning_n_minus_1(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True)
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        # Fill origin: Pondok Pinang
        orig_clear = page.locator("[data-testid='origin-location-clear-btn']")
        if orig_clear.count() > 0:
            orig_clear.click()
        orig_input = page.locator("[data-testid='origin-location-input']")
        orig_input.click()
        orig_input.fill("Pondok Pinang")
        page.locator("[data-testid='origin-location-option-0']").wait_for(state="visible", timeout=8000)
        page.locator("[data-testid='origin-location-option-0']").click()

        # Fill destination: Stasiun Rangkasbitung
        dest_clear = page.locator("[data-testid='dest-location-clear-btn']")
        if dest_clear.count() > 0:
            dest_clear.click()
        dest_input = page.locator("[data-testid='dest-location-input']")
        dest_input.click()
        dest_input.fill("Rangkasbitung")
        page.locator("[data-testid='dest-location-option-0']").wait_for(state="visible", timeout=8000)
        page.locator("[data-testid='dest-location-option-0']").click()

        # Mode Tiba Pukul 10:00, Buffer 10 mnt
        page.locator("[data-testid='mode-arrive-by-btn']").click()
        page.locator("[data-testid='target-time-input']").fill("10:00")
        page.locator("[data-testid='toggle-buffer-panel-btn']").click()
        buf_slider = page.locator("[data-testid='arrival-buffer-slider']")
        buf_slider.wait_for(state="visible")
        assert buf_slider.input_value() == "10", f"Expected default buffer 10, got {buf_slider.input_value()}"

        with page.expect_response(lambda r: "/api/v1/plan/journey" in r.url and r.status == 200):
            page.locator("[data-testid='plan-submit-btn']").click()

        page.locator("[data-testid='planner-results']").wait_for(state="visible", timeout=10000)

        # Assert KBY or PDJ selected and KBY available
        kby_chip = page.locator("[data-testid='alt-origin-station-KBY']")
        pdj_chip = page.locator("[data-testid='alt-origin-station-PDJ']")
        assert kby_chip.count() > 0, "Expected KBY to be available in alternativeOriginStations"
        kby_active = "active" in (kby_chip.get_attribute("class") or "")
        pdj_active = pdj_chip.count() > 0 and "active" in (pdj_chip.get_attribute("class") or "")
        assert kby_active or pdj_active, "Expected KBY or PDJ to be selected as origin station"

        # Assert N-1 active by default and hero departure clock HH:MM
        n1_tab = page.locator("[data-testid='variant-tab-N-1']")
        assert n1_tab.get_attribute("aria-selected") == "true", "Expected N-1 tab active by default"
        hero_n1 = page.locator("[data-testid='hero-leave-time']").inner_text().strip()
        assert re.match(r"^\d{2}:\d{2}$", hero_n1), f"Invalid hero clock: {hero_n1}"

        # Capture full-page mobile screenshot with N-1 result showing
        page.screenshot(path=str(SCRATCH_DIR / "e2e_mobile_planner.png"), full_page=True)

        # Switch to N and N-2 verifying hero clock changes
        n_tab = page.locator("[data-testid='variant-tab-N']")
        n_tab.click()
        hero_n = page.locator("[data-testid='hero-leave-time']").inner_text().strip()
        assert hero_n != hero_n1, f"Expected N leave time ({hero_n}) to differ from N-1 ({hero_n1})"

        n2_tab = page.locator("[data-testid='variant-tab-N-2']")
        if n2_tab.count() > 0:
            n2_tab.click()
            hero_n2 = page.locator("[data-testid='hero-leave-time']").inner_text().strip()
            assert hero_n2 != hero_n1 and hero_n2 != hero_n, (
                f"Expected N-2 leave time ({hero_n2}) to differ from N-1 ({hero_n1}) and N ({hero_n})"
            )
        else:
            hero_n2 = "(N/A)"

        n1_tab.click()

        # Adjust buffer slider (10 -> 20) and verify recalculation triggers
        with page.expect_response(lambda r: "/api/v1/plan/journey" in r.url and r.status == 200, timeout=10000):
            buf_slider.fill("20")
        page.wait_for_timeout(200)
        hero_buf20 = page.locator("[data-testid='hero-leave-time']").inner_text().strip()
        assert re.match(r"^\d{2}:\d{2}$", hero_buf20)

        # Download .ics and verify BEGIN:VCALENDAR
        with page.expect_download(timeout=10000) as dl_info:
            page.locator("[data-testid='download-ics-btn']").click()
        dl = dl_info.value
        dl_path = dl.path()
        assert dl_path is not None, "ICS download path was None"
        ics_content = Path(dl_path).read_text(encoding="utf-8")
        assert ics_content.startswith("BEGIN:VCALENDAR"), (
            f"ICS did not start with BEGIN:VCALENDAR: {ics_content[:80]}"
        )

        # Save routine -> verify floating toast feedback appears
        page.locator("[data-testid='save-routine-btn']").click()
        toast_el = page.locator("[data-testid='planner-toast']")
        toast_el.wait_for(state="visible", timeout=5000)
        assert "disimpan" in toast_el.inner_text().lower()

        return f"Selected {'KBY' if kby_active else 'PDJ'}, N-1={hero_n1}, N={hero_n}, N-2={hero_n2}, buf20={hero_buf20}, .ics + toast valid"
    finally:
        ctx.close()


def run_t3_desktop_multimodal(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(
        viewport={"width": 1440, "height": 900},
        geolocation={"latitude": -6.5955, "longitude": 106.7905},
        permissions=["geolocation"],
    )
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        # Origin: Stasiun Bogor
        page.locator("[data-testid='origin-location-clear-btn']").click()
        orig_input = page.locator("[data-testid='origin-location-input']")
        orig_input.click()
        orig_input.fill("Stasiun Bogor")
        page.locator("[data-testid='origin-location-option-0']").wait_for(state="visible", timeout=8000)
        page.locator("[data-testid='origin-location-option-0']").click()

        # Destination: Caffe X / Kopi Kalyan Senopati
        page.locator("[data-testid='dest-location-clear-btn']").click()
        dest_input = page.locator("[data-testid='dest-location-input']")
        dest_input.click()
        dest_input.fill("Kopi Kalyan")
        page.locator("[data-testid='dest-location-option-0']").wait_for(state="visible", timeout=8000)
        page.locator("[data-testid='dest-location-option-0']").click()

        page.locator("[data-testid='mode-arrive-by-btn']").click()
        page.locator("[data-testid='target-time-input']").fill("09:00")

        with page.expect_response(lambda r: "/api/v1/plan/journey" in r.url and r.status == 200):
            page.locator("[data-testid='plan-submit-btn']").click()

        page.locator("[data-testid='planner-results']").wait_for(state="visible", timeout=10000)

        # Assert Bogor origin station in timeline / chips
        timeline_text = page.locator("[data-testid='multimodal-timeline-card']").inner_text()
        assert "Bogor" in timeline_text, f"Expected Bogor in timeline, got: {timeline_text[:200]}"

        # Assert route focus toggle defaults to active ("Hanya Rute Saya")
        focus_btn = page.locator("[data-testid='toggle-route-focus-btn']")
        focus_btn.wait_for(state="visible", timeout=8000)
        assert focus_btn.get_attribute("aria-pressed") == "true", (
            "Route focus mode must default to active when a plan is displayed"
        )
        assert "Hanya Rute Saya" in focus_btn.inner_text()

        # Assert Jakarta dest station (KBY/SUD/CW/PLM) selected & switchable chips exist
        dest_chips = page.locator("[data-testid^='alt-dest-station-']")
        chip_count = dest_chips.count()
        assert chip_count >= 2, f"Expected switchable dest station chips (>=2), got {chip_count}"

        active_dest_id = None
        alt_dest_chip = None
        for i in range(chip_count):
            chip = dest_chips.nth(i)
            tid = chip.get_attribute("data-testid") or ""
            st_id = tid.replace("alt-dest-station-", "")
            cls = chip.get_attribute("class") or ""
            if "active" in cls:
                active_dest_id = st_id
            elif alt_dest_chip is None:
                alt_dest_chip = chip

        assert active_dest_id in {"KBY", "SUD", "CW", "PLM", "MRI", "TEB"}, (
            f"Unexpected selected Jakarta dest station: {active_dest_id}"
        )

        # Verify Walk / Transum / Ojol cards render with fare text & valid links
        for card_id in ("walk", "transum", "ojol_motor"):
            card = page.locator(f"[data-testid='last-mile-card-{card_id}']")
            assert card.is_visible(), f"Missing last-mile card: {card_id}"
            gmaps_href = page.locator(f"[data-testid='lastmile-gmaps-{card_id}']").get_attribute("href") or ""
            assert gmaps_href.startswith("https://www.google.com/maps/dir/"), (
                f"Invalid Google Maps dir link for {card_id}: {gmaps_href}"
            )

        gojek_href = page.locator("[data-testid='lastmile-gojek-ojol_motor']").get_attribute("href") or ""
        grab_href = page.locator("[data-testid='lastmile-grab-ojol_motor']").get_attribute("href") or ""
        assert gojek_href.startswith("https://"), f"Invalid Gojek link: {gojek_href}"
        assert grab_href.startswith("https://"), f"Invalid Grab link: {grab_href}"

        # Allow split map route overlay & GPS marker to render/fitBounds before screenshot
        page.wait_for_timeout(1200)
        gps_marker = page.locator("[data-testid='user-location-marker']")
        assert gps_marker.count() >= 1, "Expected user GPS marker to appear when geolocation is granted"
        page.screenshot(path=str(SCRATCH_DIR / "e2e_desktop_planner.png"))

        # Verify Light <-> Dark theme toggle updates data-theme & map style cleanly
        theme_btn = page.locator("[data-testid='theme-toggle-btn']")
        theme_btn.click()
        page.wait_for_timeout(1200)
        assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "dark"
        page.screenshot(path=str(SCRATCH_DIR / "e2e_desktop_planner_dark.png"))
        theme_btn.click()
        page.wait_for_timeout(300)

        # Click alternate station chip and verify update
        assert alt_dest_chip is not None
        alt_id = (alt_dest_chip.get_attribute("data-testid") or "").replace("alt-dest-station-", "")
        with page.expect_response(lambda r: "/api/v1/plan/journey" in r.url and r.status == 200):
            alt_dest_chip.click()
        page.wait_for_timeout(200)
        assert "active" in (page.locator(f"[data-testid='alt-dest-station-{alt_id}']").get_attribute("class") or ""), (
            f"Clicking alternate station chip {alt_id} did not activate it"
        )

        return f"Origin Bogor -> {active_dest_id} (switched to {alt_id}), Walk/Transum/Ojol + GMaps/Gojek/Grab links verified"
    finally:
        ctx.close()


def run_t4_gmaps_parser_and_ssrf(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        page.locator("[data-testid='dest-location-clear-btn']").click()
        dest_input = page.locator("[data-testid='dest-location-input']")
        gmaps_url = "https://www.google.com/maps/place/Kopi+Kalyan/@-6.2368,106.8112,17z"

        with page.expect_response(lambda r: "/api/v1/geo/parse-link" in r.url and r.status == 200, timeout=10000):
            dest_input.fill(gmaps_url)

        page.wait_for_timeout(250)
        resolved_val = dest_input.input_value()
        assert "Kopi Kalyan" in resolved_val, f"Expected resolved input to contain 'Kopi Kalyan', got '{resolved_val}'"
        badge_text = page.locator("[data-testid='dest-location-source-badge']").inner_text().strip()
        assert "Google Maps" in badge_text, f"Expected Google Maps badge, got '{badge_text}'"
    finally:
        ctx.close()

    # SSRF guard checks via urllib
    ssrf_urls = [
        "http://127.0.0.1:8080/api/v1/health",
        "http://169.254.169.254/latest/meta-data",
        "https://evil.com/maps",
    ]
    for bad in ssrf_urls:
        status, payload = http_json("POST", f"{BASE_URL}/api/v1/geo/parse-link", {"url": bad})
        assert status == 400, f"Expected HTTP 400 for SSRF URL '{bad}', got {status}: {payload}"

    return "GMaps link resolved to 'Kopi Kalyan' + 3/3 SSRF targets returned HTTP 400"


def run_t5_ka_lokal_interconnect(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        with page.expect_response(lambda r: "/api/v1/plan/journey" in r.url and r.status == 200, timeout=10000):
            page.locator("[data-testid='preset-kebayoran-cilegon']").click()

        page.locator("[data-testid='planner-results']").wait_for(state="visible", timeout=10000)

        # Assert Access by KAI ticket banner
        lokal_banner = page.locator("[data-testid='warning-ka-lokal']")
        assert lokal_banner.is_visible(), "KA Lokal ticket reminder banner must be visible"
        assert "Access by KAI" in lokal_banner.inner_text(), "Banner must mention Access by KAI"

        # Assert Rangkasbitung transfer step in timeline
        timeline_text = page.locator("[data-testid='multimodal-timeline-card']").inner_text()
        assert "Pindah kereta di Rangkasbitung" in timeline_text, (
            f"Expected Rangkasbitung transfer step in timeline, got: {timeline_text}"
        )

        # Assert KRL + KA Lokal fare breakdown visible
        fare_text = page.locator("[data-testid='fare-summary-card']").inner_text()
        assert "Tiket KRL:" in fare_text and "Tiket KA Lokal" in fare_text, (
            f"Expected KRL + KA Lokal fare breakdown, got: {fare_text}"
        )

        return "KBY -> CLG shows RK transfer step, Access by KAI banner, and KRL + KA Lokal fare breakdown"
    finally:
        ctx.close()


def run_t6_live_map_and_station_sheet(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")
        page.locator(".side-rail [data-testid='nav-map']").click()

        map_container = page.locator("[data-testid='live-map-container']")
        map_container.wait_for(state="visible", timeout=10000)

        # Wait for either MapLibre canvas or SVG fallback to render markers
        page.wait_for_selector(
            "[data-testid='live-map-container'] canvas, [data-testid='live-map-container'] svg.map-fallback-svg",
            timeout=10000,
        )

        # Filter by Rangkasbitung line
        rk_filter = page.locator("[data-testid='map-line-filter-RANGKAS']")
        rk_filter.wait_for(state="visible", timeout=8000)
        with page.expect_response(lambda r: "/api/v1/trains/live" in r.url and r.status == 200, timeout=10000):
            rk_filter.click()

        page.wait_for_selector("[data-testid='station-marker-KBY']", state="visible", timeout=10000)
        page.wait_for_timeout(700)
        train_count = page.locator("[data-testid^='train-marker-']").count()
        station_count = page.locator("[data-testid^='station-marker-']").count()
        assert train_count >= 1 or station_count >= 1, "Expected at least 1 train or station marker"
        if train_count >= 1:
            first_train = page.locator("[data-testid^='train-marker-']").first
            train_txt = (first_train.get_attribute("aria-label") or first_train.text_content() or "").strip()
            assert "→" in train_txt and "KA" in train_txt, f"Expected X->N route tag on train marker, got: {train_txt}"

        page.screenshot(path=str(SCRATCH_DIR / "e2e_live_map.png"))

        # Click KBY station marker to open StationAccessSheet
        kby_marker = page.locator("[data-testid='station-marker-KBY']").first
        try:
            kby_marker.click(timeout=4000)
        except Exception:
            # If a moving train marker is directly on top of the 9px station dot, dispatch click on the marker
            kby_marker.dispatch_event("click")

        sheet = page.locator("[data-testid='station-access-sheet']")
        sheet.wait_for(state="visible", timeout=10000)
        page.locator("[data-testid='sheet-tab-access']").click()
        sheet.locator("#sec-gates").wait_for(state="visible", timeout=10000)

        sheet_text = sheet.inner_text()
        sheet_lower = sheet_text.lower()
        assert "Stasiun Kebayoran" in sheet_text, f"Expected Stasiun Kebayoran in sheet, got: {sheet_text[:200]}"
        for section_heading in (
            "Pintu Masuk & Keluar",
            "Area Parkir",
            "Titik Drop-Off Ojol",
            "Konektor Transum",
            "Perkiraan lokasi",
        ):
            assert section_heading.lower() in sheet_lower, f"Missing section '{section_heading}' in StationAccessSheet"

        page.wait_for_timeout(300)
        page.screenshot(path=str(SCRATCH_DIR / "e2e_station_access.png"))

        # Access points are estimates, so the map opens the station itself
        page.locator("[data-testid='focus-station-btn']").click()
        sheet.wait_for(state="hidden", timeout=5000)
        page.get_by_role("button", name="Hapus penanda fokus").locator("xpath=..").filter(
            has_text="Stasiun Kebayoran"
        ).wait_for(timeout=5000)

        return f"Map rendered ({train_count} trains, {station_count} stations on RANGKAS); KBY access sheet verified"
    finally:
        ctx.close()


def run_t7_schedule_and_offline_cache(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        # Ensure Service Worker is active and reload once online so /assets/* are cached for offline reload
        page.evaluate("() => navigator.serviceWorker ? navigator.serviceWorker.ready : Promise.resolve()")
        page.wait_for_timeout(500)
        page.reload(wait_until="networkidle")
        page.evaluate("() => navigator.serviceWorker ? navigator.serviceWorker.ready : Promise.resolve()")

        # Switch to Jadwal tab
        page.locator(".bottom-nav [data-testid='nav-schedule']").click()
        page.locator("[data-testid='schedule-station-search']").wait_for(state="visible", timeout=8000)

        # Select Kebayoran
        search_input = page.locator("[data-testid='schedule-station-search']")
        search_input.click()
        search_input.fill("Kebayoran")
        kby_opt = page.locator("[data-testid='schedule-station-opt-KBY']")
        kby_opt.wait_for(state="visible", timeout=8000)
        with page.expect_response(lambda r: "/api/v1/stations/KBY/departures" in r.url and r.status == 200, timeout=10000):
            kby_opt.click()

        # Favorite KBY so offline reload opens KBY directly from localStorage
        fav_btn = page.locator("[data-testid='schedule-favorite-toggle-btn']")
        if "Tersimpan" not in fav_btn.inner_text():
            fav_btn.click()

        # Ensure departures load (if late at night in WIB and empty, switch queryTime to 07:00)
        page.wait_for_timeout(300)
        if page.locator("[data-testid^='departure-row-']").count() == 0:
            with page.expect_response(lambda r: "/api/v1/stations/KBY/departures" in r.url and r.status == 200, timeout=10000):
                page.locator("[data-testid='schedule-time-input']").fill("07:00")

        page.locator("[data-testid='schedule-departure-board']").wait_for(state="visible", timeout=10000)
        dep_count = page.locator("[data-testid^='departure-row-']").count()
        assert dep_count >= 1, "Expected >= 1 departure row at Kebayoran"

        # Tap first departure row -> open stop-by-stop modal -> verify "Lacak di Peta" -> close
        page.locator("[data-testid^='departure-row-']").first.click()
        modal = page.locator("[data-testid='trip-detail-modal']")
        modal.wait_for(state="visible", timeout=10000)
        track_btn = page.locator("[data-testid='trip-modal-track-btn']")
        assert track_btn.is_visible() and "Lacak di Peta" in track_btn.inner_text()
        page.locator("[data-testid='trip-modal-close-btn']").click()
        modal.wait_for(state="hidden", timeout=5000)

        page.screenshot(path=str(SCRATCH_DIR / "e2e_schedule.png"), full_page=True)

        # Offline test
        allow_offline_flag["offline"] = True
        ctx.set_offline(True)
        page.evaluate("window.dispatchEvent(new Event('offline'))")

        page.reload(wait_until="domcontentloaded")
        page.locator("[data-testid='offline-banner']").wait_for(state="visible", timeout=10000)

        page.locator(".bottom-nav [data-testid='nav-schedule']").click()
        page.locator("[data-testid='schedule-departure-board']").wait_for(state="visible", timeout=10000)
        offline_dep_count = page.locator("[data-testid^='departure-row-']").count()
        assert offline_dep_count >= 1, "Expected cached departures to render in offline mode"
        assert page.locator("[data-testid='schedule-offline-cache-notice']").is_visible(), (
            "Expected schedule offline cache notice to be visible"
        )

        # Restore online
        ctx.set_offline(False)
        page.evaluate("window.dispatchEvent(new Event('online'))")
        allow_offline_flag["offline"] = False

        return f"Kebayoran loaded {dep_count} departures, modal + 'Lacak di Peta' verified, offline reload rendered {offline_dep_count} cached rows"
    finally:
        ctx.set_offline(False)
        allow_offline_flag["offline"] = False
        ctx.close()


def run_t8_reports_and_saved_places(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")
        page.locator(".bottom-nav [data-testid='nav-info']").click()
        page.locator("[data-testid='info-profile-tab']").wait_for(state="visible", timeout=8000)

        # Open "Lapor Kondisi" form and submit on Rangkasbitung (DELAY, 10 mnt)
        page.locator("[data-testid='toggle-report-form-btn']").click()
        page.locator("[data-testid='report-form']").wait_for(state="visible", timeout=5000)
        page.locator("[data-testid='report-line-select']").select_option("RANGKAS")
        page.locator("[data-testid='report-category-select']").select_option("DELAY")
        page.locator("[data-testid='report-delay-input']").fill("10")
        page.locator("[data-testid='report-note-input']").fill("Antrean sinyal lintas Serpong")

        with page.expect_response(lambda r: r.request.method == "POST" and "/api/v1/reports" in r.url and r.status == 201, timeout=10000):
            page.locator("[data-testid='submit-report-btn']").click()

        report_card = page.locator("[data-testid^='report-card-']").first
        report_card.wait_for(state="visible", timeout=8000)
        card_tid = report_card.get_attribute("data-testid") or ""
        report_id = card_tid.replace("report-card-", "")
        assert "Belum Terverifikasi" in report_card.inner_text(), (
            f"Expected new report to show 'Belum Terverifikasi', got: {report_card.inner_text()}"
        )

        # Click "Masih Terjadi" vote button -> verify confirmCount increments & becomes Terverifikasi
        vote_btn = page.locator(f"[data-testid='vote-confirm-{report_id}']")
        with page.expect_response(lambda r: f"/api/v1/reports/{report_id}/vote" in r.url and r.status == 200, timeout=10000):
            vote_btn.click()

        page.wait_for_timeout(200)
        assert "Masih Terjadi (1)" in vote_btn.inner_text(), (
            f"Expected vote button to increment to (1), got: {vote_btn.inner_text()}"
        )
        assert "Terverifikasi" in report_card.inner_text() and "Belum Terverifikasi" not in report_card.inner_text(), (
            f"Expected report to become 'Terverifikasi', got: {report_card.inner_text()}"
        )

        # The server identifies voters by network address; X-Forwarded-For stands in for another rider
        other_rider = {"X-Forwarded-For": "203.0.113.7"}
        vote_url = f"{BASE_URL}/api/v1/reports/{report_id}/vote"
        second_status, second_body = http_json("POST", vote_url, {"voteType": "CONFIRM"}, other_rider)
        assert second_status == 200 and second_body.get("report", {}).get("confirmCount") == 2, (
            f"Expected second rider vote 200 with confirmCount=2, got {second_status}: {second_body}"
        )
        dup_status, dup_body = http_json("POST", vote_url, {"voteType": "CONFIRM"}, other_rider)
        assert dup_status == 409, f"Expected HTTP 409 for duplicate vote, got {dup_status}: {dup_body}"

        # Add Saved Place: Rumah at Kebayoran
        page.locator("[data-testid='saved-place-label-input']").fill("Rumah")
        page.locator("[data-testid='saved-place-station-select']").select_option("KBY")
        page.locator("[data-testid='save-place-btn']").click()

        page.locator("[data-testid^='saved-place-']").first.wait_for(state="visible", timeout=5000)
        assert "Rumah" in page.locator("[data-testid^='saved-place-']").first.inner_text()

        # Reload and switch back to Info & Profil, assert Rumah persisted in localStorage
        page.reload(wait_until="networkidle")
        page.locator(".bottom-nav [data-testid='nav-info']").click()
        page.locator("[data-testid^='saved-place-']").first.wait_for(state="visible", timeout=5000)
        persisted_text = page.locator("[data-testid^='saved-place-']").first.inner_text()
        assert "Rumah" in persisted_text and "Kebayoran" in persisted_text, (
            f"Expected persisted 'Rumah' at 'Kebayoran', got: {persisted_text}"
        )
        stored_places = page.evaluate("JSON.parse(window.localStorage.getItem('keretaja.savedPlaces.v1') || '[]')")
        assert any(p.get("label") == "Rumah" for p in stored_places), (
            f"Saved place 'Rumah' missing in localStorage: {stored_places}"
        )

        return "Report created (Belum Terverifikasi) -> confirmed (Terverifikasi), dup vote 409, Saved Place 'Rumah' persisted"
    finally:
        ctx.close()


def run_t9_merak_and_live_checkin(
    browser: Any,
    page_errors: list[str],
    http_5xx: list[str],
    allow_offline_flag: dict[str, bool],
) -> str:
    # Verify POST /api/v1/trains/checkin and overlay on /api/v1/trains/live
    status_live, body_live = http_json("GET", f"{BASE_URL}/api/v1/trains/live?time=08:00")
    assert status_live == 200 and len(body_live.get("trains", [])) > 0, "Expected active trains at 08:00"
    target = body_live["trains"][0]
    target_train = target["trainNo"]

    st_ci, body_ci = http_json(
        "POST",
        f"{BASE_URL}/api/v1/trains/checkin",
        # A check-in only counts near where the train should be
        {"trainNo": target_train, "lat": target["lat"], "lng": target["lng"]},
    )
    assert st_ci == 201 and body_ci.get("ok") is True, f"Expected 201 check-in, got {st_ci}: {body_ci}"

    st_after, body_after = http_json("GET", f"{BASE_URL}/api/v1/trains/live?time=08:00")
    assert st_after == 200 and body_after.get("crowdsourcedCount", 0) >= 1
    found = next((t for t in body_after.get("trains", []) if t["trainNo"] == target_train), None)
    assert found and found.get("isCrowdsourced") is True, "Expected checked-in train flagged isCrowdsourced=True"

    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    attach_error_listeners(page, page_errors, http_5xx, allow_offline_flag)
    try:
        page.goto(BASE_URL, wait_until="networkidle")

        # Schedule tab: click Krenceng quick-jump chip & verify KEN code + 24h WIB input
        page.locator(".side-rail [data-testid='nav-schedule']").click()
        krc_chip = page.locator("[data-testid='schedule-lokal-chip-KRC']")
        krc_chip.wait_for(state="visible", timeout=8000)
        with page.expect_response(lambda r: "/api/v1/stations/KRC/departures" in r.url and r.status == 200, timeout=10000):
            krc_chip.click()
        page.locator("[data-testid='schedule-station-header']").wait_for(state="visible", timeout=8000)
        hdr_text = page.locator("[data-testid='schedule-station-header']").inner_text()
        assert "Krenceng" in hdr_text and "KEN" in hdr_text, f"Expected Krenceng (KEN) header, got: {hdr_text}"

        page.locator("[data-testid='schedule-time-input']").fill("05:00")
        page.locator("[data-testid='schedule-time-input']").blur()
        page.wait_for_timeout(400)
        body_txt = page.locator("main").inner_text()
        assert "AM" not in body_txt and "PM" not in body_txt, "Schedule UI must use 24h WIB, never AM/PM"
        page.screenshot(path=str(SCRATCH_DIR / "e2e_desktop_schedule_krc.png"))

        # Map tab: click MERAK filter chip and capture Merak/Krenceng/Cilegon corridor screenshot
        page.locator(".side-rail [data-testid='nav-map']").click()
        page.locator("[data-testid='map-line-filter-MERAK']").wait_for(state="visible", timeout=8000)
        page.locator("[data-testid='map-line-filter-MERAK']").click()
        page.wait_for_selector("[data-testid='station-marker-KRC']", state="visible", timeout=10000)
        page.wait_for_timeout(1200)
        assert page.locator("[data-testid='station-marker-CLG']").count() >= 1
        assert page.locator("[data-testid='station-marker-MER']").count() >= 1
        page.screenshot(path=str(SCRATCH_DIR / "e2e_live_map_merak.png"))

        return f"Krenceng (KEN) 24h board OK, Merak corridor markers OK, check-in overlay on {target_train} OK"
    finally:
        ctx.close()


def main() -> int:
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    cleanup_runtime_reports()

    env = {**os.environ, "PORT": "8080", "HOST": "127.0.0.1"}
    server_proc = subprocess.Popen(
        ["node", "server.js"],
        cwd=str(ROOT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    results: list[tuple[str, str, str]] = []
    page_errors: list[str] = []
    http_5xx: list[str] = []
    allow_offline_flag = {"offline": False}

    try:
        wait_for_health(timeout_sec=20.0)

        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path=CHROME_PATH,
                headless=True,
                args=CHROME_ARGS,
            )
            try:
                tests: list[tuple[str, Callable[..., str]]] = [
                    ("T1 (Responsive & Visual Integrity)", run_t1_responsive_integrity),
                    ("T2 (Backward Planning N-1)", run_t2_backward_planning_n_minus_1),
                    ("T3 (Door-to-Door Multimodal + GPS)", run_t3_desktop_multimodal),
                    ("T4 (Google Maps Parser + SSRF)", run_t4_gmaps_parser_and_ssrf),
                    ("T5 (KA Lokal Interconnect)", run_t5_ka_lokal_interconnect),
                    ("T6 (Live Map & Station Access)", run_t6_live_map_and_station_sheet),
                    ("T7 (Schedule Board + Offline Cache)", run_t7_schedule_and_offline_cache),
                    ("T8 (Community Reports & Saved Places)", run_t8_reports_and_saved_places),
                    ("T9 (Merak KA Lokal + GPS Check-In)", run_t9_merak_and_live_checkin),
                ]

                for name, fn in tests:
                    try:
                        detail = fn(browser, page_errors, http_5xx, allow_offline_flag)
                        results.append((name, "PASS", detail))
                    except Exception as exc:
                        results.append((name, "FAIL", f"{type(exc).__name__}: {exc}"))
            finally:
                browser.close()
    finally:
        if server_proc.poll() is None:
            server_proc.terminate()
            try:
                server_proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                server_proc.kill()
                server_proc.wait(timeout=3.0)
        cleanup_runtime_reports()

    print("\n=== KeretAja E2E Verification Results ===")
    print(f"{'Test':<40} | {'Status':<6} | Detail")
    print("-" * 110)
    for name, status, detail in results:
        print(f"{name:<40} | {status:<6} | {detail}")
    print("-" * 110)
    print(f"pageerror count: {len(page_errors)}")
    for err in page_errors:
        print(f"  [pageerror] {err}")
    print(f"HTTP >=500 count (excluding offline): {len(http_5xx)}")
    for err in http_5xx:
        print(f"  [5xx] {err}")

    screenshots = [
        SCRATCH_DIR / "e2e_mobile_planner.png",
        SCRATCH_DIR / "e2e_desktop_planner.png",
        SCRATCH_DIR / "e2e_desktop_planner_dark.png",
        SCRATCH_DIR / "e2e_live_map.png",
        SCRATCH_DIR / "e2e_live_map_merak.png",
        SCRATCH_DIR / "e2e_schedule.png",
        SCRATCH_DIR / "e2e_desktop_schedule_krc.png",
        SCRATCH_DIR / "e2e_station_access.png",
    ]
    print("Screenshots:")
    for sc in screenshots:
        exists = sc.exists()
        size = sc.stat().st_size if exists else 0
        print(f"  {sc} ({'OK' if exists and size > 0 else 'MISSING'}, {size} bytes)")

    all_passed = (
        all(status == "PASS" for _, status, _ in results)
        and len(page_errors) == 0
        and len(http_5xx) == 0
        and all(sc.exists() and sc.stat().st_size > 0 for sc in screenshots)
    )
    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
