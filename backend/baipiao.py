"""Baipiao Community OIDC. The subject, never the email, identifies a returning member."""
from fastapi import HTTPException

from . import linuxsb, member_oidc
from .core import now

ISSUER = 'https://baipiao.org/bbs'
PREFIX = '/api/member/oauth/baipiao'
CALLBACK = PREFIX + '/callback'


class Provider(member_oidc.Provider):
    key = result_key = 'baipiao'
    label = '白嫖社区'
    issuer = ISSUER
    authorize = ISSUER + '/connect/authorize'
    token = ISSUER + '/api/connect/token'
    jwks = ISSUER + '/.well-known/jwks.json'
    userinfo = ISSUER + '/api/connect/userinfo'
    require_iss = True


def install(db):
    with db.connect(write=True) as con:
        con.execute("""
            CREATE TABLE IF NOT EXISTS member_baipiao (
                subject TEXT PRIMARY KEY NOT NULL,
                member_id TEXT NOT NULL UNIQUE REFERENCES member_accounts(id),
                nickname TEXT NOT NULL, picture TEXT NOT NULL,
                registered INTEGER NOT NULL, created INTEGER NOT NULL)
        """)


def resolve(con, client_id, info, flow, create_member, require_active):
    from .members import mailbox_address

    if info.get('active') is not True:
        raise HTTPException(423)
    # The issuer is fixed, and Baipiao issues public subjects across applications.
    subject = info['sub']
    name, picture = member_oidc.profile(info)
    link = con.execute('SELECT member_id FROM member_baipiao WHERE subject=?', (subject,)).fetchone()
    member_id = flow['member_id']
    if member_id:
        require_active(con, flow)
        if link or con.execute('SELECT 1 FROM member_baipiao WHERE member_id=?', (member_id,)).fetchone():
            raise HTTPException(409)
    elif link:
        member_id = link[0]
        if not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1', (member_id,)).fetchone():
            raise HTTPException(403)
        con.execute('UPDATE member_baipiao SET nickname=?,picture=? WHERE subject=?', (name, picture, subject))
        return member_id
    else:
        if info.get('email_verified') is not True or not isinstance(info.get('email'), str):
            raise HTTPException(422)
        try:
            email = mailbox_address(info['email'])
        except ValueError:
            raise HTTPException(422) from None
        if con.execute('SELECT 1 FROM member_accounts WHERE email=?', (email,)).fetchone():
            raise HTTPException(409)
        member_id = create_member(con, email, flow['invite'], name if len(name) >= 2 else '')
    con.execute("""INSERT INTO member_baipiao(subject,member_id,nickname,picture,registered,created)
                   VALUES(?,?,?,?,?,?)""", (subject, member_id, name, picture, not flow['member_id'], now()))
    return member_id


def register(app, db, session, require_active, create_member, issue_session, source_address, cookie):
    install(db)
    return member_oidc.register(app, db, session, require_active, create_member, issue_session, source_address, cookie,
                                provider_type=Provider, resolve=resolve, prefix=PREFIX, local_alias=linuxsb.CALLBACK)
