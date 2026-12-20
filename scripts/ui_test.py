"""Run after npm run build. Local fixtures only, no network requests."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import json, os
root=Path(__file__).resolve().parent.parent
dist=root/"web"/"dist"
state={"endpoint":"https://mails.uov.me/mcp","settings":{"enabled":True,"allowDelete":False,"defaultDomain":"example.org","createLimit":20,"sendLimit":30,"randomLength":10},"domains":["example.net","example.org"],"accounts":[{"id":1,"name":"主账号","email":"root@example.org","primary":True,"managed":False,"unread":1,"group":""},{"id":2,"name":"测试","email":"example@example.org","primary":False,"managed":True,"unread":5,"group":"归档"}],"clients":[],"drafts":[],"logs":[],"stats":{"calls":0,"created":1,"sent":0}}
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('MCP_TEST_BROWSER'))
    for width in (390,1366):
        page=browser.new_page(viewport={"width":width,"height":860})
        errors=[]
        page.on("pageerror",lambda error: errors.append(str(error)))
        def intercept(route):
            url=route.request.url
            if url.endswith('/api/state'):
                route.fulfill(json=state)
            elif '/assets/' in url:
                route.fulfill(path=dist/'assets'/url.split('/')[-1])
            elif url=='https://mails.uov.me/':
                route.fulfill(path=dist/'index.html')
            else: route.abort()
        page.route("**/*",intercept)
        page.goto("https://mails.uov.me/")
        page.locator('.dashboard').wait_for(timeout=5000)
        for tab in ["dashboard","inboxes","clients","drafts","logs","settings","guide"]:
            page.evaluate("(tab)=>location.hash=tab",tab)
            page.wait_for_timeout(160)
            assert page.evaluate("document.documentElement.scrollWidth")<=width, (width,tab)
            if tab=="inboxes":
                assert page.get_by_role('button',name='删除',exact=True).last.is_disabled()
                page.get_by_role('button',name='创建邮箱',exact=True).first.click(timeout=3000)
                assert page.locator('#inbox-domain').input_value(timeout=3000)=='example.org'
                page.keyboard.press("Escape")
            if os.environ.get("MCP_TEST_SCREEN") and tab=="dashboard":
                page.screenshot(path=str(Path(os.environ['MCP_TEST_SCREEN'])/('console-'+str(width)+'.png')))
        assert not errors, errors
        page.close()
        print('PASS console',width)
    bridge=root.parent/"cloud-mail"/"mail-vue"/"public"
    if bridge.exists():
        page=browser.new_page()
        origins=[]
        def handoff(route):
            path=route.request.url.split('?')[0]
            if path.endswith('/mcp-connect'):
                route.fulfill(path=bridge/'mcp-connect.html')
            elif path.endswith('/mcp-connect.js'):
                route.fulfill(path=bridge/'mcp-connect.js')
            elif path.endswith('/api/my/mcp-ticket'):
                origins.append(route.request.headers.get('origin'))
                route.fulfill(json={'code':200,'data':{'ticket':'fixture'}})
            elif path.endswith('/admin/callback'):
                origins.append(route.request.headers.get('origin'))
                route.fulfill(body='done')
            else: route.abort()
        page.route('**/*',handoff)
        page.goto("https://mail.uov.me/mcp-connect?state="+'a'*64)
        page.evaluate("localStorage.setItem('token','local-test')")
        page.locator('#approve').click()
        page.wait_for_timeout(250)
        assert origins==['https://mail.uov.me']*2,origins
        print('PASS login handoff')
    browser.close()
