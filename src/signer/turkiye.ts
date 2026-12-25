import data from './turk-kokleri.json'

/**
 * Türkiye'deki elektronik sertifika hizmet sağlayıcılarının sertifikaları (kurum listesi: BTK).
 * Kökler Kamu SM'nin yayımladığı güvenilir kök deposundan alındı ve parmak izleri ikinci bir kaynakla karşılaştırıldı:
 * `teyit: kurum` kurumun kendi HTTPS adresi, `teyit: arsiv` deponun Internet Archive'daki eski kopyası (2018; Kurumsal Sürüm 2 için 2025).
 * Mali mühür kişisel e-imza değil, şirket mührüdür; kökleri bu yüzden ayrı listededir.
 */
const der = (l: { der: string }[]): Uint8Array[] => l.map((c) => Buffer.from(c.der, 'base64'))
export const turkRoots: Uint8Array[] = der([...data.kokler, ...data.maliMuhurKokleri])
/** Kişisel sertifika ile kök arasındaki halkalar. Tek başlarına güven vermezler; imzaya konmamışlarsa zinciri tamamlarlar. */
export const turkIntermediates: Uint8Array[] = der([...data.altKokler, ...data.maliMuhurAltKokleri])
