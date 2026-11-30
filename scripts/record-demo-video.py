"""Record the AgentMeter demo video: walkthrough of the live Vercel site."""
import os
import time
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

URL = "https://agentmeter-one.vercel.app/"
OUT_DIR = "/home/hatch/workspace/agentmeter/assets/demo-video"

# Chromium cannot do proxy auth against this VM's egress proxy, so it goes
# through the local forward proxy (scripts/egress-forward-proxy.py, started
# separately on 127.0.0.1:18080). The egress proxy MITMs TLS, so cert errors
# are ignored for this local screen recording only.
PROXY = {"server": "http://127.0.0.1:18080"}

NAV = [
    ("Overview", 5),
    ("Service Marketplace", 6),
    ("Agent Dashboard", 6),
    ("Provider Dashboard", 5),
    ("Transaction Explorer", 6),
    ("Policy Manager", 5),
]

with sync_playwright() as p:
    browser = p.chromium.launch(
        headless=True, proxy=PROXY, args=["--ignore-certificate-errors"]
    )
    ctx = browser.new_context(
        viewport={"width": 1280, "height": 720},
        record_video_dir=OUT_DIR,
        record_video_size={"width": 1280, "height": 720},
    )
    page = ctx.new_page()
    page.goto(URL, wait_until="domcontentloaded", timeout=60000)
    page.get_by_role("button", name="Overview").first.wait_for(timeout=30000)
    page.wait_for_timeout(3000)
    for label, dwell in NAV:
        page.get_by_role("button", name=label).first.click()
        page.wait_for_timeout(dwell * 1000)
        if label == "Transaction Explorer":
            # Open the newest settlement tx on the Aevum explorer while here.
            try:
                link = page.locator("a[href*='explorer-test.qday.info/tx/']").first
                with ctx.expect_page(timeout=8000) as new_page_info:
                    link.click()
                tx_page = new_page_info.value
                tx_page.wait_for_timeout(5000)
                tx_page.close()
                page.wait_for_timeout(1000)
            except Exception as e:
                print("tx link step skipped:", e)
    page.wait_for_timeout(2000)
    ctx.close()
    browser.close()

print("done — video in", OUT_DIR)
