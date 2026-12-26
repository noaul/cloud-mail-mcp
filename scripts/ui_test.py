"""Run after npm run build. Local fixtures only, no network requests."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os, re, time
root=Path(__file__).resolve().parent.parent
dist=root/"web"/"dist"
state={"endpoint":"https://mails.example.org/mcp","settings":{"enabled":True,"allowDelete":False,"defaultDomain":"example.org","createLimit":20,"sendLimit":30,"randomLength":10},"domains":["example.net","example.org"],"accounts":[{"id":1,"name":"主账号","email":"root@example.org","primary":True,"managed":False,"unread":1,"group":""},{"id":2,"name":"测试","email":"example@example.org","primary":False,"managed":True,"unread":5,"group":"归档"}],"clients":[],"drafts":[],"logs":[],"stats":{"calls":0,"created":1,"sent":0}}
state['clients']=[dict(id='desktop',name='Codex',kind='token',permissions=['read'],mode='all',accounts=[],created=int(time.time()*1000)-300000)]
state["accounts"][0].update(source="primary",sourceName="主账号",callers=[])
state["accounts"][1].update(source="desktop",sourceName="Codex",callers=[{"id":"phone","name":"手机"}])
state["accounts"].append(dict(id=3,name="个人",email="manual@example.net",primary=False,managed=False,
    unread=0,group="手动创建",source="manual",sourceName="原邮箱手动创建",callers=[{"id":"desktop","name":"Codex"}]))
state["drafts"]=[dict(id="demo",revision=42,accountId=2,to=["sample@example.org"],subject="本周项目安排",text="计划　本周安排",html='<div style="font-size:18px"><h1 style="font-size:24px">计划</h1><p>本周安排</p></div>',created=int(time.time()*1000)-300000,status="draft")]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('MCP_TEST_BROWSER'))
    for width in (390,1366):
        page=browser.new_page(viewport={"width":width,"height":860})
        errors=[]
        page.set_default_timeout(4000)
        state["settings"].update(pattern="mixed",startsWith="",randomLength=10)
        ext_grants=[]
        posts=[]
        page.on("pageerror",lambda error: errors.append(str(error)))
        def intercept(route):
            url=route.request.url
            if url.endswith('/api/state'):
                route.fulfill(json=state)
            elif url.endswith('/api/externalList'):
                route.fulfill(json=dict(configured=True,errors=[],grants=ext_grants,accounts=[
                    dict(id='cn:1',email='cn@example.org',name='国内',unread=2),
                    dict(id='global:1',email='abroad@example.org',name='国外',unread=4)]))
            elif url.endswith('/api/signatures'):
                data=route.request.post_data_json
                if "signature" in data: posts.append(data)
                route.fulfill(json={"signature":"Test "+data["account"]})
            elif url.endswith('/api/drafts') and route.request.post_data_json["action"]=="preview":
                posts.append(route.request.post_data_json)
                route.fulfill(json={"html":"<p>预览标题</p>"})
            elif url.endswith('/api/externalGrant'):
                payload=route.request.post_data_json
                posts.append(payload)
                ext_grants[:]=[g for g in ext_grants if g['clientId']!=payload['clientId']]+([payload] if payload.get('accounts') else [])
                route.fulfill(json={'ok':True})
            elif url.endswith('/api/keys'):
                posts.append(route.request.post_data_json)
                route.fulfill(json={"token":"cma_"+"0"*64})
            elif url.endswith('/api/inboxes/batch'):
                payload=route.request.post_data_json
                posts.append(payload)
                created=[dict(id=100+i,email=f"{it['prefix']}@{it.get('domain','example.org')}",name=payload.get('name',''),group=payload.get('group','手动创建')) for i,it in enumerate(payload['items'])]
                route.fulfill(json={"ok":True,"created":created,"failed":[]})
            elif url.endswith('/api/manage/batch'):
                payload=route.request.post_data_json
                posts.append(payload)
                ids=payload.get('accountIds') or [it['accountId'] for it in payload.get('items',[])]
                route.fulfill(json={"ok":True,"succeeded":ids,"failed":[]})
            elif url.endswith(('/api/settings','/api/inboxes','/api/drafts','/api/clients/update')):
                posts.append(route.request.post_data_json)
                if url.endswith('/api/settings'):
                    state["settings"].update(posts[-1])
                route.fulfill(json={"ok":True})
            elif '/assets/' in url:
                route.fulfill(path=dist/'assets'/url.split('/')[-1])
            elif url in ('https://mails.example.org/','https://mails.example.org/docs'):
                route.fulfill(path=dist/'index.html')
            else: route.abort()
        page.route("**/*",intercept)
        page.emulate_media(color_scheme=os.environ.get("MCP_SCREEN_THEME","light"))
        page.goto("https://mails.example.org/")
        page.locator('.dashboard').wait_for(timeout=5000)
        for group_title in ("邮箱管理","授权与接入","系统"):
            assert group_title in page.locator(".sidebar-nav").text_content()
        if width >= 1000:
            page.get_by_role("button", name="外观", exact=True).click()
            page.get_by_role("button", name="酱紫", exact=True).click()
            assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--mh-accent').trim()") == "#7c3aed"
            page.get_by_role("button", name="拂晓蓝", exact=True).click()
            page.get_by_role("button", name="关闭外观设置", exact=True).click()
        for tab in ["dashboard","inboxes","clients","external","api","drafts","logs","settings","guide"]:
            page.evaluate("(tab)=>location.hash=tab",tab)
            page.wait_for_timeout(160)
            assert page.evaluate("document.documentElement.scrollWidth")<=width, (width,tab)
            if tab=='clients':
                assert '自建 · 全部邮箱' in page.locator('.client-list').inner_text()
                assert '读取邮件' in page.locator('.client-list').inner_text()
                page.get_by_role('button',name='编辑权限',exact=True).click()
                chip_texts=[t.strip() for t in page.locator('#client-auth-form .perm-chip').all_inner_texts()]
                assert chip_texts==['读取邮件','创建邮箱','管理邮箱','直接发信','附件访问','删除邮箱'], chip_texts
                assert not page.locator('.rules-builder').is_visible()
                page.locator('input[name="client-access-mode"][value="selected"]').check()
                assert page.locator('.rules-builder').is_visible()
                page.locator('.rule-chip').filter(has_text='归档').click()
                page.get_by_placeholder('自定义前缀',exact=True).fill('MAN, root')
                save=page.get_by_role('button',name='保存授权',exact=True)
                before=len(posts)
                save.click()
                page.get_by_text('还有未添加的分组、前缀或后缀',exact=False).wait_for()
                assert len(posts)==before
                page.get_by_role('button',name='添加前缀',exact=True).click()
                assert '命中 2 / 3' in page.locator('.scope-summary').inner_text()
                save.click()
                save.wait_for(state='hidden')
                assert len(posts)==before+1 and posts[-1]['groups']==['归档'] and posts[-1]['prefixes']==['man','root']
                page.get_by_role('button',name='第三方授权',exact=True).click()
                ext_chip_texts=[t.strip() for t in page.locator('#client-auth-form .perm-chip').all_inner_texts()]
                assert ext_chip_texts==['读取邮件','附件访问','已读星标','草稿审批'], ext_chip_texts
                page.locator('label').filter(has_text='cn@example.org').last.click()
                page.locator('#client-auth-form .perm-chip').filter(has_text='读取邮件').click()
                page.get_by_role('button',name='保存授权',exact=True).click()
                page.get_by_role('button',name='保存授权',exact=True).wait_for(state='hidden')
                assert posts[-1]==dict(clientId='desktop',accounts=['cn:1'],permissions=['read'])
                page.locator('.client-list').get_by_text('第三方 · cn@example.org',exact=True).wait_for()
            if tab=='external':
                assert 'cn@example.org' in page.locator('body').inner_text()
                assert '配置授权' not in page.locator('body').inner_text()
            if tab=="api":
                page.get_by_role("button",name="新建密钥").click()
                page.get_by_placeholder("例如 小米手机").fill("移动端")
                assert not page.get_by_label("读取验证码",exact=True).is_checked()
                assert not page.get_by_label("删除邮箱",exact=True).is_checked()
                page.get_by_label("读取验证码",exact=True).check()
                page.get_by_role("button",name="生成密钥").click()
                page.get_by_text("请保存 API 密钥").wait_for()
                assert posts[-1]["permissions"]==["create","code"] and not posts[-1]["ai"]
                page.get_by_role("button",name="已保存").click()
                assert "cma_" not in page.locator("body").inner_text()
            if tab=="inboxes":
                assert page.get_by_role('button',name='删除',exact=True).last.is_disabled()
                assert page.locator(".search-box").bounding_box()["width"]>=200
                if width<500:
                    assert page.locator(".table-wrap").evaluate("(t)=>t.scrollWidth<=t.clientWidth")
                field=lambda name: page.get_by_label(name,exact=True)
                rows=page.locator(".email-copy-btn")
                field("按创建客户端筛选").select_option("desktop")
                field("按调用客户端筛选").select_option("phone")
                field("按邮箱后缀筛选").select_option("example.org")
                assert rows.count()==1 and "example@example.org" in rows.first.inner_text()
                field("按邮箱后缀筛选").select_option("example.net")
                assert rows.count()==0
                page.get_by_text("重置筛选").click()
                assert rows.count()==3
                field("按分组筛选").select_option("手动创建")
                assert rows.count()==1 and 'manual@example.net' in rows.first.inner_text()
                page.get_by_text("重置筛选").click()
                if os.getenv("MCP_TEST_SCREEN"):
                    page.screenshot(path=str(Path(os.environ["MCP_TEST_SCREEN"])/f"filters-{width}.png"))
                page.get_by_role('button',name='创建邮箱',exact=True).first.click(timeout=3000)
                assert page.locator('#inbox-domain').input_value(timeout=3000)=='example.org'
                assert page.locator("#inbox-group").input_value()=="手动创建"
                field("前缀总长度").fill("5")
                field("固定开头").fill("ViP")
                field("生成规则").select_option("repeatDigits")
                page.get_by_text("换一个").click()
                preview=page.locator(".preview-value").inner_text()
                assert re.fullmatch(r"vip(\d)\1@example\.org",preview),preview
                if os.getenv("MCP_TEST_SCREEN"):
                    page.screenshot(path=str(Path(os.environ["MCP_TEST_SCREEN"])/f"prefix-{width}.png"))
                confirm=page.get_by_role('button',name='确认创建')
                confirm.click()
                confirm.wait_for(state="hidden")
                assert posts[-1]==dict(prefix=preview.split("@")[0],domain="example.org",group="手动创建")
                page.get_by_role('button',name='创建邮箱',exact=True).first.click()
                page.get_by_text("手动输入",exact=True).click()
                page.locator("#inbox-prefix").fill("a")
                assert confirm.is_disabled()
                page.locator("#inbox-prefix").fill("ROOT")
                assert confirm.is_disabled()
                page.locator("#inbox-prefix").fill("xy")
                confirm.click()
                confirm.wait_for(state="hidden")
                assert posts[-1]["prefix"]=="xy"
                # Batch create: same prefix across multiple domains
                page.get_by_role('button',name='批量创建',exact=True).click()
                page.locator('#batch-same-prefix').fill('team')
                bconfirm=page.get_by_role('button',name='确认创建 (2)',exact=True)
                bconfirm.click()
                bconfirm.wait_for(state='hidden')
                assert posts[-1]==dict(items=[dict(prefix='team',domain='example.org'),dict(prefix='team',domain='example.net')],group='手动创建')
                # Batch create: same prefix + sequential numbers
                page.get_by_role('button',name='批量创建',exact=True).click()
                page.get_by_role('button',name='同前缀 + 序号',exact=True).click()
                page.locator('#batch-seq-prefix').fill('proj')
                page.locator('#batch-seq-count').fill('3')
                bconfirm3=page.get_by_role('button',name='确认创建 (3)',exact=True)
                bconfirm3.click()
                bconfirm3.wait_for(state='hidden')
                assert posts[-1]['items']==[dict(prefix='proj01',domain='example.org'),dict(prefix='proj02',domain='example.org'),dict(prefix='proj03',domain='example.org')]
                # Batch manage: select accounts, check delete disabled, batch group
                page.get_by_label('选择邮箱 example@example.org',exact=True).check()
                page.get_by_label('选择邮箱 manual@example.net',exact=True).check()
                assert page.get_by_role('button',name='批量删除',exact=True).is_disabled()
                assert page.evaluate("document.documentElement.scrollWidth")<=width
                page.get_by_role('button',name='批量分组',exact=True).click()
                page.locator('#batch-manage-input').fill('项目A')
                page.get_by_role('button',name='保存',exact=True).click()
                page.get_by_role('button',name='保存',exact=True).wait_for(state='hidden')
                assert posts[-1]==dict(action='group',accountIds=[2,3],group='项目A')
                page.get_by_role('button',name='取消选择',exact=True).click()
            if tab=="settings":
                field("生成规则").select_option("repeatLetters")
                field("前缀总长度").fill("2")
                page.get_by_role('button',name='保存设置').click()
                page.get_by_text("当前配置与服务端一致").wait_for()
                assert posts[-1]["randomLength"]==2 and posts[-1]["pattern"]=="repeatLetters"
                assert posts[-1]["allowDelete"] is False
            if tab=="drafts":
                preview=page.frame_locator("iframe.mail-preview")
                preview.locator("h1").wait_for()
                assert preview.locator("h1").evaluate("e=>getComputedStyle(e).fontSize")=="24px"
                assert preview.locator("p").evaluate("e=>getComputedStyle(e).fontSize")=="18px"
                assert page.locator("iframe.mail-preview").get_attribute("sandbox")==""
                assert "审批" not in page.locator("body").inner_text()
                button=lambda name:page.get_by_role("button",name=name,exact=True)
                dialog=page.get_by_role("dialog")
                button("邮箱签名").click()
                dialog.locator("select option[value='global:1']").wait_for(state="attached")
                dialog.locator("select").select_option("global:1")
                page.wait_for_function("document.querySelector('[aria-label=签名内容]').value==='Test global:1'")
                dialog.locator("textarea").fill("Example")
                button("保存签名").click()
                dialog.wait_for(state="hidden")
                assert posts[-1]=={'account':'global:1','signature':'Example'}
                button("写邮件").click()
                page.get_by_label("收件人",exact=True).fill("reader@example.org")
                page.get_by_label("邮件主题",exact=True).fill("Project")
                page.get_by_label("正文标题",exact=True).fill("项目进展")
                page.get_by_label("模板",exact=False).select_option("academic")
                text=page.get_by_label("正文内容")
                text.fill("Test <Demo>")
                text.select_text()
                button("加粗").click()
                assert text.input_value()=="<strong>Test &lt;Demo&gt;</strong>"
                assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+2")
                if os.environ.get("MCP_TEST_SCREEN"):
                    page.screenshot(path=str(Path(os.environ['MCP_TEST_SCREEN'])/f"compose-{width}.png"))
                button("预览").click()
                button("手机").click()
                assert posts[-1]["input"]["bodyFontSize"]==16
                assert posts[-1]["input"]["fontFamily"]=="times"
                assert page.locator("iframe.preview").get_attribute("sandbox")==""
                button("继续编辑").click()
                button("保存草稿").click()
                dialog.wait_for(state="hidden")
                assert posts[-1]["action"]=="create"
                button("编辑").click()
                page.get_by_label("正文内容").fill("修改后")
                button("保存草稿").click()
                dialog.wait_for(state="hidden")
                assert posts[-1]["fields"]["text"]=="修改后" and posts[-1]["revision"]==42 and posts[-1]["action"]=="update"
                page.get_by_role("button",name="发送草稿",exact=True).click()
                page.get_by_role("button",name="立即发送",exact=True).click()
                page.get_by_role("button",name="立即发送",exact=True).wait_for(state="hidden")
                assert posts[-1]==dict(id="demo",action="send",revision=42)
            if os.environ.get("MCP_TEST_SCREEN") and tab=="dashboard":
                page.screenshot(path=str(Path(os.environ['MCP_TEST_SCREEN'])/('console-'+str(width)+'.png')))
        page.goto("https://mails.example.org/docs")
        page.get_by_text("REST API 使用指南").wait_for()
        page.get_by_role("button",name="Python").click()
        assert "import os, requests" in page.locator("body").inner_text()
        assert page.evaluate("document.documentElement.scrollWidth")<=width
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
        page.goto("https://mail.example.org/mcp-connect?state="+'a'*64)
        page.evaluate("localStorage.setItem('token','local-test')")
        page.locator('#approve').click()
        page.wait_for_timeout(250)
        assert origins==['https://mail.example.org']*2,origins
        print('PASS login handoff')
    browser.close()
