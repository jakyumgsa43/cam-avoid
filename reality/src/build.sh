# 빌드: npm i three@0.187.0 esbuild 후 이 폴더에서 실행 → ../app.js
npx esbuild main.js --bundle --minify --format=esm --target=es2020 --outfile=../app.js
