export const WSL_UTF16_TEXT = 'Ubuntu\nDebian\n'
export const WSL_UTF8_TEXT = 'Ubuntu\nUbuntu-24.04\n'
export const WSL_ODD_BUFFER = Buffer.from([0x55, 0, 0x00])
export const WSL_NUL_TEXT = 'Error\0: invalid path'
export const WSL_NUL_DELIMITED_TEXT = '/home/me/a\0/home/me/b\0'

export const REGISTRY_KEY = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
export const REGISTRY_GUID = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
export const REGISTRY_DISTRO = 'Ubuntu-24.04'
export const REGISTRY_DEFAULT_TEXT = `\r\n${REGISTRY_KEY}\r\n    DefaultDistribution    REG_SZ    ${REGISTRY_GUID}\r\n\r\n`
export const REGISTRY_DISTRIBUTION_TEXT = `\r\n${REGISTRY_KEY}\\${REGISTRY_GUID}\r\n    DistributionName    REG_SZ    ${REGISTRY_DISTRO}\r\n\r\n`

export function registryFakeCalls (encoding: 'text' | 'utf16le') {
  return [
    { match: { file: 'reg.exe', argsContains: ['/v', 'DefaultDistribution'] }, code: 0,
      stdout: { [encoding]: REGISTRY_DEFAULT_TEXT } },
    { match: { file: 'reg.exe', argsContains: ['/v', 'DistributionName'] }, code: 0,
      stdout: { [encoding]: REGISTRY_DISTRIBUTION_TEXT } },
  ]
}
