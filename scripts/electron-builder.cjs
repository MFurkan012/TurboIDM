const fs = require('node:fs');
const path = require('node:path');

/**
 * package.json içindeki "build" yapılandırmasını okur;
 * build.portable.icon tanımını build.win.icon ile eşler ve electron-builder şema
 * doğrulayıcısına uyumlu yapılandırma nesnesini döndürür.
 */
module.exports = () => {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  const rawBuild = JSON.parse(JSON.stringify(pkg.build || {}));

  const portableIcon = rawBuild.portable?.icon;
  if (portableIcon && rawBuild.win) {
    rawBuild.win.icon = portableIcon;
  }
  if (rawBuild.portable && Object.prototype.hasOwnProperty.call(rawBuild.portable, 'icon')) {
    delete rawBuild.portable.icon;
  }

  return rawBuild;
};
