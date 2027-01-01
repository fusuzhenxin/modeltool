"""Linux.SB OIDC identity mapping for public members."""
import json
import re

from fastapi import HTTPException

from . import member_oidc
from .core import digest, now


ISSUER = 'https://linux.sb'
API = 'https://sb.luyou.net/forum_oauth_'
PREFIX = '/api/member/oauth/linuxsb'
CALLBACK = PREFIX + '/callback'


class Provider(member_oidc.Provider):
    key = 'linuxsb'
    result_key = 'sb'
    label = 'Linux.SB'
    issuer = ISSUER
    authorize = ISSUER + '/forum_oauth_authorize'
    token = API + 'token'
    jwks = API + 'jwks'
    userinfo = API + 'userinfo'


def install(db):
    with db.connect(write=True) as con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS member_linuxsb (
                issuer TEXT NOT NULL, client_id TEXT NOT NULL, subject TEXT NOT NULL,
                member_id TEXT NOT NULL UNIQUE REFERENCES member_accounts(id),
                nickname TEXT NOT NULL, picture TEXT NOT NULL, created INTEGER NOT NULL,
                PRIMARY KEY(issuer,client_id,subject));
        ''')


def resolve(con, client_id, info, flow, create_member, require_active):
    identity = (ISSUER, client_id, info['sub'])
    link = con.execute('SELECT member_id FROM member_linuxsb WHERE issuer=? AND client_id=? AND subject=?',
                       identity).fetchone()
    name, picture = member_oidc.profile(info)
    if flow['member_id']:
        require_active(con, flow)
        member_id = flow['member_id']
        if link or con.execute('SELECT 1 FROM member_linuxsb WHERE member_id=?', (member_id,)).fetchone():
            raise HTTPException(409)
    elif link:
        member_id = link[0]
        if not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1', (member_id,)).fetchone():
            raise HTTPException(403)
        con.execute('UPDATE member_linuxsb SET nickname=?, picture=? WHERE member_id=?', (name, picture, member_id))
        return member_id
    else:
        email = (info.get('email') or '').lower()
        if not re.fullmatch(r'[a-z0-9._+-]{1,128}@oauth\.linux\.sb', email):
            email = digest(json.dumps(identity))[:32] + '@linuxsb.invalid'
        if con.execute('SELECT 1 FROM member_accounts WHERE email=?', (email,)).fetchone():
            raise HTTPException(409)
        member_id = create_member(con, email, flow['invite'], name if len(name) >= 2 else '')
    con.execute('INSERT INTO member_linuxsb VALUES(?,?,?,?,?,?,?)', (*identity, member_id, name, picture, now()))
    return member_id


def register(app, db, session, require_active, create_member, issue_session, source_address, cookie):
    install(db)
    return member_oidc.register(app, db, session, require_active, create_member, issue_session, source_address, cookie,
                                provider_type=Provider, resolve=resolve, prefix=PREFIX)
