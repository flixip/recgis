'''GDAL 命令行工具的通用运行层（纯子进程，不碰文件句柄）。

三块：
    工具路径   大写常量，import 时 shutil.which 探测一次，没装为 None
    命令组装   每个工具一个 cmd_* 函数，argv 用列表拼——Windows 路径
               的反斜杠/空格/中文都安全，不走字符串模板免引号地狱
    运行器     run(cmd, mode)：quiet 捕获 / raw 直通 / tqdm|percent
               解析 GDAL 家族通用的 "0...10...20..." 百分比流

加新工具三步：大写常量一行 + cmd_* 函数一个 + run(mode=...) 直接用。
'''
import shutil
import subprocess
import sys

# ---- 工具路径：import 时探测一次 ----
GDALADDO = shutil.which('gdaladdo')
GDALWARP = shutil.which('gdalwarp')
GDALBUILDVRT = shutil.which('gdalbuildvrt')
GDALEDIT = shutil.which('gdal_edit')
GDALTRANSLATE = shutil.which('gdal_translate')
GDALINFO = shutil.which('gdalinfo')


# ---- 命令组装：argv 列表 ----

def gdaladdo_cmd(path, factors=None, resample='average', clean=False,
                 extra_args=None):
    '''拼 gdaladdo 的 argv：[-clean | -r resample] extra_args path [factors...]'''
    if GDALADDO is None:
        raise FileNotFoundError('gdaladdo 命令未找到')
    factors = [2, 4, 8, 16] if factors is None else factors
    cmd = [GDALADDO]
    cmd += ['-clean'] if clean else ['-r', resample]
    if extra_args:
        cmd += list(extra_args)
    cmd.append(path)
    if not clean:
        cmd += [str(f) for f in factors]
    return cmd


def _nodata_text(value):
    '''nodata 的 argv 文本：float('nan') / 'nan' 统一成 gdal 认的 'nan'。'''
    text = str(value)
    return 'nan' if text.lower() == 'nan' else text


def gdalwarp_cmd(src, dst, crs, res=None, resample=None,
                 src_crs=None, srcnodata=None, dstnodata=None,
                 tap=False, dstalpha=False, extra_args=None):
    '''拼 gdalwarp 的 argv（重投影）：
    [-s_srs src_crs] -t_srs crs [-tr rx ry] [-r method] [-tap]
    [-srcnodata v] [-dstnodata v] [-dstalpha] *extra src dst。
    crs / src_crs: 'EPSG:32650' / 32650 / CRS 对象（str() 后交给 gdal 解析）
    res:  目标像元大小（-tr）：单值或 (rx, ry)；None 让 gdal 自定
    resample: 重采样方法（影像用 bilinear/cubic，类别栅格用 near）；
              None 不传 -r，走 gdal 默认（near）
    tap:  目标范围按 res 对齐（-tap；必须同时给 res）
    dstalpha: 生成 alpha 波段；与 dstnodata 互斥'''
    if GDALWARP is None:
        raise FileNotFoundError('gdalwarp 命令未找到')
    if tap and res is None:
        raise ValueError('tap 需要同时给 res（-tr）')
    if dstalpha and dstnodata is not None:
        raise ValueError('dstalpha 与 dstnodata 不能同时给')
    cmd = [GDALWARP]
    if src_crs is not None:
        if isinstance(src_crs, int):
            src_crs = f'EPSG:{src_crs}'
        cmd += ['-s_srs', str(src_crs)]
    if isinstance(crs, int):             # gdal 的 -t_srs 不认裸整数
        crs = f'EPSG:{crs}'
    cmd += ['-t_srs', str(crs)]
    if res is not None:
        rx, ry = (res, res) if not isinstance(res, (tuple, list)) else res
        cmd += ['-tr', str(rx), str(ry)]
    if resample:
        cmd += ['-r', resample]
    if tap:
        cmd += ['-tap']
    if srcnodata is not None:
        cmd += ['-srcnodata', _nodata_text(srcnodata)]
    if dstnodata is not None:
        cmd += ['-dstnodata', _nodata_text(dstnodata)]
    if dstalpha:
        cmd += ['-dstalpha']
    if extra_args:
        cmd += list(extra_args)
    cmd += [src, dst]
    return cmd


def gdalbuildvrt_cmd(paths, out, extra_args=None):
    '''拼 gdalbuildvrt 的 argv：*extra out src...（同网格对齐子块的
    零拷贝拼接——VRT 只记路径，读时按窗取源）。
    注意输出 VRT 是**位置参数**，gdalbuildvrt 没有 -o 选项。'''
    if GDALBUILDVRT is None:
        raise FileNotFoundError('gdalbuildvrt 命令未找到')
    cmd = [GDALBUILDVRT]
    if extra_args:
        cmd += list(extra_args)
    cmd += [out, *paths]
    return cmd


def gdal_edit_cmd(path, extra_args=None):
    '''拼 gdal_edit 的 argv（就地改元数据不重写像元）：
    *extra path。常用 extra：['-unsetstats'] 清统计、['-stats'] /
    ['-approx_stats'] 算并持久化统计、['-mo', 'KEY=VALUE'] 加标签。'''
    if GDALEDIT is None:
        raise FileNotFoundError('gdal_edit 命令未找到')
    cmd = [GDALEDIT]
    if extra_args:
        cmd += list(extra_args)
    cmd.append(path)
    return cmd


def gdaltranslate_cmd(src, dst, extra_args=None):
    '''拼 gdal_translate 的 argv（格式/形态转换，COG 重写就靠它）：
    *extra src dst。extra 常用：['-of', 'COG', '-co', 'COMPRESS=DEFLATE']、
    ['-ot', 'Float32']、['-a_nodata', 'nan']。'''
    if GDALTRANSLATE is None:
        raise FileNotFoundError('gdal_translate 命令未找到')
    cmd = [GDALTRANSLATE]
    if extra_args:
        cmd += list(extra_args)
    cmd += [src, dst]
    return cmd


def gdalinfo_cmd(path, hist=False, json=False, extra_args=None):
    '''拼 gdalinfo 的 argv：[-hist] [-json] *extra path。
    -hist 让 GDAL 现算直方图，-json 让它连同 buckets 一起以 JSON 吐出来，
    省掉解析那段 "0...10...20" 文本。'''
    if GDALINFO is None:
        raise FileNotFoundError('gdalinfo 命令未找到')
    cmd = [GDALINFO]
    if hist:
        cmd.append('-hist')
    if json:
        cmd.append('-json')
    if extra_args:
        cmd += list(extra_args)
    cmd.append(path)
    return cmd


# ---- 运行器 ----

def _run_capture(cmd, timeout, **kwargs):
    '''quiet：捕获 stdout，失败抛 RuntimeError（带 stdout 定位原因）'''
    result = subprocess.run(cmd, capture_output=True, text=True,
                            timeout=timeout, **kwargs)
    if result.returncode != 0:
        # GDAL 的诊断大多走 stderr（"ERROR 6: ..."），只报 stdout 会把原因丢掉
        detail = f'{result.stdout or ""}{result.stderr or ""}'.strip()
        raise RuntimeError(
            f'{cmd[0]}运行失败，返回码 {result.returncode}\n{detail}')
    return result.stdout


def _run_passthrough(cmd, timeout, **kwargs):
    '''raw：输出直通终端，不捕获'''
    result = subprocess.run(cmd, text=True, timeout=timeout, **kwargs)
    if result.returncode != 0:
        raise RuntimeError(f'{cmd[0]}运行失败，返回码 {result.returncode}')
    return ''


def _run_progress(cmd, timeout, use_tqdm=True, on_progress=None):
    '''解析 GDAL 家族通用的 "0...10...20..." 百分比流并渲染。
    百分比回落 = 进入新的一层，进度自动重置（概览逐层构建的节奏）。

    on_progress(pct)：给了回调就**不画进度条、也不往 stdout 写**，
    百分比只喂给回调（每个百分点一次）。服务端的后台任务靠它在
    不污染日志的前提下拿到真实进度。'''
    silent = on_progress is not None
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, bufsize=0)
    output = []
    num_buf = ''
    last_pct = 0
    pbar = None
    if use_tqdm and not silent:
        from tqdm import tqdm
        pbar = tqdm(total=100, desc='building', unit='%')
    try:
        while True:
            ch = proc.stdout.read(1)
            if not ch:
                break
            output.append(ch)
            if ch.isdigit():
                num_buf += ch
                continue
            if num_buf:
                pct = int(num_buf)
                if 0 <= pct <= 100:
                    if pct < last_pct:
                        if pbar:
                            pbar.reset()
                        last_pct = 0
                    if pct > last_pct:
                        if pbar:
                            pbar.update(pct - last_pct)
                        elif not silent:
                            sys.stdout.write(f'\rbuilding {pct}%')
                            sys.stdout.flush()
                        last_pct = pct
                        if on_progress is not None:
                            on_progress(pct)
                num_buf = ''
            if ch == '\n':
                last_pct = 0
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise RuntimeError(f'{cmd[0]}超时 ({timeout}s)')
    finally:
        if pbar:
            pbar.close()
        elif not use_tqdm and not silent:
            sys.stdout.write('\n')
            sys.stdout.flush()
    if proc.returncode != 0:
        tail = ''.join(output)[-400:]
        raise RuntimeError(f'{cmd[0]}失败，返回码 {proc.returncode}\n{tail}')
    return ''.join(output)


def run(cmd, timeout=3600, mode='quiet', on_progress=None, **kwargs):
    '''运行外部命令，返回 stdout（tqdm/percent 模式返回完整原始输出）。
    mode:
        quiet    捕获输出，结束返回（默认）
        raw      输出直通终端
        tqdm     百分比流 -> tqdm 进度条
        percent  百分比流 -> 单行百分数
    on_progress(pct)：进度回调，**优先级高于 mode**——命令照常跑，
        百分比只喂回调，终端上一行都不输出（后台任务/服务端用）。'''
    if on_progress is not None:
        return _run_progress(cmd, timeout, use_tqdm=False,
                             on_progress=on_progress)
    if mode == 'quiet':
        return _run_capture(cmd, timeout, **kwargs)
    if mode == 'raw':
        return _run_passthrough(cmd, timeout, **kwargs)
    if mode == 'tqdm':
        return _run_progress(cmd, timeout, use_tqdm=True)
    if mode == 'percent':
        return _run_progress(cmd, timeout, use_tqdm=False)
    raise ValueError(f'未知 mode: {mode}，可选 quiet/raw/tqdm/percent')
