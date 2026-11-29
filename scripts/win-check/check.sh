#!/bin/sh
# 不开 Windows，先检查 Windows 上用的两个工具能不能编译：scripts/windows-tool.cs、scripts/windows-backdrop.cs。
#
# 用 .NET SDK（dotnet）编，但面向 .NET Framework 4.8、语言版本限定成 C# 5：
# Windows 上系统自带的 csc 就是这两样，所以这里过了，那边基本也能过。
# 只能查编译错误；程序本身要在 Windows 上才运行得了。
#
# 用法：scripts/win-check/check.sh
# 第一次运行要从 NuGet 下载 .NET Framework 的引用程序集，之后不用。产物放在 src-tauri/target/win-check 下。
set -eu
cd "$(dirname "$0")/../.."
OUT="$PWD/src-tauri/target/win-check"

status=0
for tool in windows-tool windows-backdrop; do
  echo "== $tool.cs =="
  dotnet build scripts/win-check/check.csproj -nologo \
    -p:Source=$tool.cs -p:AssemblyName=$tool \
    -p:BaseIntermediateOutputPath="$OUT/$tool/obj/" -p:MSBuildProjectExtensionsPath="$OUT/$tool/obj/" \
    -o "$OUT/$tool/bin" || status=1
done
if [ "$status" -eq 0 ]; then echo "两个工具都能编译"; fi
exit $status
