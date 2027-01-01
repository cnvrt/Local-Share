const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') {
    return;
  }

  const rcedit = require('rcedit');
  const exeName = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.resolve(__dirname, '../assets/icon.ico');

  await rcedit(exePath, {
    icon: iconPath,
    'file-version': '1.0.0',
    'product-version': '1.0.0',
    'version-string': {
      ProductName: 'LocalShare',
      FileDescription: 'LocalShare — Offline LAN File Sharing & Walkie-Talkie',
      InternalName: 'LocalShare',
      OriginalFilename: 'LocalShare.exe',
      CompanyName: 'LocalShare',
    },
  });
};
