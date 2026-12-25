"""Testlerin sahte sertifikaları. Hiçbiri gerçek bir kişiye ait değildir. Gerekli: pip install cryptography"""
from datetime import datetime, timedelta
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as s
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import AuthorityInformationAccessOID, ExtendedKeyUsageOID, NameOID, ObjectIdentifier

D = Path(__file__).parent
start = datetime(2026, 1, 1)
name = lambda cn: x509.Name([x509.NameAttribute(NameOID.COUNTRY_NAME, "TR"), x509.NameAttribute(NameOID.COMMON_NAME, cn)])
rsa_key = lambda: rsa.generate_private_key(65537, 2048)

def cert(cn, key, issuer=None, ca=False, tsa=False, begin=start, days=9000, ocsp=False, urls=None):
    parent, parent_key = issuer or (None, key)
    b = (x509.CertificateBuilder().subject_name(name(cn)).issuer_name(parent.subject if parent else name(cn))
         .public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(begin).not_valid_after(begin + timedelta(days=days))
         .add_extension(x509.BasicConstraints(ca, None), True)
         .add_extension(x509.KeyUsage(not ca, not ca and not tsa, False, False, False, ca, ca, False, False), True)
         .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), False)
         .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(parent_key.public_key()), False))
    if urls:
        uri = lambda x: x509.UniformResourceIdentifier(f"http://127.0.0.1:48213/{x}")
        b = b.add_extension(x509.CRLDistributionPoints([x509.DistributionPoint([uri(urls["crl"])], None, None, None)]), False)
        access = [x509.AccessDescription(AuthorityInformationAccessOID.CA_ISSUERS, uri(urls["issuer"]))]
        if "ocsp" in urls: access.append(x509.AccessDescription(AuthorityInformationAccessOID.OCSP, uri(urls["ocsp"])))
        b = b.add_extension(x509.AuthorityInformationAccess(access), False)
    if ocsp: b = b.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.OCSP_SIGNING]), False).add_extension(x509.OCSPNoCheck(), False)
    elif tsa: b = b.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.TIME_STAMPING]), True)
    elif not ca: b = b.add_extension(x509.UnrecognizedExtension(ObjectIdentifier("1.3.6.1.5.5.7.1.3"), bytes.fromhex("300a3008060604008e460101")), False)
    return b.sign(parent_key, hashes.SHA256())

pem = lambda k: k.private_bytes(s.Encoding.PEM, s.PrivateFormat.PKCS8, s.NoEncryption())
ca_key = rsa_key(); ca = cert("Sahte Test Köku", ca_key, ca=True)
(D / "ca.pem").write_bytes(ca.public_bytes(s.Encoding.PEM))
tsa_key = rsa_key()
(D / "tsa.key").write_bytes(pem(tsa_key)); (D / "tsa.pem").write_bytes(cert("Sahte Zaman Damgasi", tsa_key, (ca, ca_key), tsa=True).public_bytes(s.Encoding.PEM))
modern = s.BestAvailableEncryption(b"sahte")
legacy = s.PrivateFormat.PKCS12.encryption_builder().kdf_rounds(2048).key_cert_algorithm(pkcs12.PBES.PBESv1SHA1And3KeyTripleDESCBC).hmac_hash(hashes.SHA1()).build(b"sahte")
def p12(file, cn, key, enc=modern, **kw):
    (D / f"{file}.p12").write_bytes(pkcs12.serialize_key_and_certificates(b"sahte", key, cert(cn, key, (ca, ca_key), **kw), [ca], enc))
k = rsa_key()
p12("rsa", "Ayşe Işık", k); p12("rsa-eski-bicim", "Ayşe Işık", k, legacy)
p12("ec", "Çağrı Öz", ec.generate_private_key(ec.SECP256R1()))
p12("eski", "Süresi Dolmuş", rsa_key(), begin=datetime(2020, 1, 1), days=365)

# Ara kurumlu zincir: testler iptal yanıtlarını 127.0.0.1:48213 üzerinden verir.
KOK = {"crl": "kok.crl", "issuer": "kok.cer"}
def save(n, c, key=None):
    (D / f"{n}.pem").write_bytes(c.public_bytes(s.Encoding.PEM))
    if key: (D / f"{n}.key").write_bytes(pem(key))
def crl(file, issuer, key, revoked=(), part=None, fill=0):
    b = x509.CertificateRevocationListBuilder().issuer_name(issuer.subject).last_update(start).next_update(start + timedelta(days=9000))
    for c, when in revoked: b = b.add_revoked_certificate(x509.RevokedCertificateBuilder().serial_number(c.serial_number).revocation_date(when).build())
    for i in range(fill): b = b.add_revoked_certificate(x509.RevokedCertificateBuilder().serial_number(i + 1).revocation_date(start).build())
    if part: b = b.add_extension(x509.IssuingDistributionPoint([x509.UniformResourceIdentifier(f"http://127.0.0.1:48213/{part}")], None, True, False, None, False, False), True)
    (D / file).write_bytes(b.sign(key, hashes.SHA256()).public_bytes(s.Encoding.DER))
sub_key = rsa_key(); sub = cert("Sahte Ara Kurum", sub_key, (ca, ca_key), ca=True, urls=KOK); save("ara", sub)
ocsp_key = rsa_key(); save("ocsp", cert("Sahte Yanitlayici", ocsp_key, (sub, sub_key), ocsp=True), ocsp_key)
tk = rsa_key(); save("tsa-uzun", cert("Sahte Zaman Damgasi 2", tk, (ca, ca_key), tsa=True, urls=KOK), tk)
uk = rsa_key(); uzun = cert("Uzun Ömürlü", uk, (sub, sub_key), urls={"crl": "ara.crl", "issuer": "ara.cer", "ocsp": "ocsp"}); save("uzun", uzun)
(D / "uzun.p12").write_bytes(pkcs12.serialize_key_and_certificates(b"sahte", uk, uzun, None, modern))
crl("kok.crl", ca, ca_key); crl("ara.crl", sub, sub_key); crl("ara-iptal.crl", sub, sub_key, [(uzun, datetime(2026, 6, 1))])
crl("ara-buyuk.crl", sub, sub_key, [(uzun, datetime(2026, 6, 1))], part="ara.crl", fill=5000)
crl("ara-parca.crl", sub, sub_key, part="ara.crl"); crl("ara-baska-parca.crl", sub, sub_key, part="baska.crl")
