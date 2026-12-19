"""Map actual worker stage messages to a labelled overall estimate."""
import re

def stage_progress(stage,previous=0):
    text=stage.lower()
    if text=='completed': value=99 # Only the parent confirms successful exports.
    elif text.startswith('preparing'): value=2
    elif text.startswith('loading'): value=5
    elif 'step' in text and (match:=re.search(r'step\s+(\d+)\s+of\s+(\d+)',text)):
        current,total=map(int,match.groups())
        value=8+40*min(current/max(total,1),1)
    elif 'extracting detailed mesh' in text:
        match=re.search(r'(\d+)%',text)
        value=48+46*(min(int(match.group(1)),100)/100 if match else 0)
    elif 'sampling geometry' in text:
        match=re.search(r'(\d+)%',text)
        value=20+65*(min(int(match.group(1)),100)/100 if match else 0)
    elif 'reconstructing' in text:value=8
    elif 'extracting mesh' in text:value=88
    elif 'exporting' in text:value=96
    else:value=previous
    return round(min(99,max(previous,value)),1)
