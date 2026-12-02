#!/bin/sh
# GitHub Pages publishes docs/. Keep it identical to the site at the repository root.
cd "$(dirname "$0")/.."
rm -rf docs
mkdir docs
cp -a index.html styles src assets .nojekyll docs/
echo "docs/ 已按仓库根目录的站点文件重新生成。"
