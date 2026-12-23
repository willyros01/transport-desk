#!/usr/bin/env python3
# Test helper: screen position of the selected file in GNOME Files (its light-blue selection box).
import sys
from PIL import Image
# Center of the selected item in GNOME Files (its light-blue selection box), in screen coordinates.
im=Image.open(sys.argv[1]).convert('RGB'); w,h=im.size; px=im.load()
xs=[];ys=[]
for y in range(0,h,2):
  for x in range(0,w,2):
    r,g,b=px[x,y]
    if 190<=r<=215 and 210<=g<=228 and 235<=b<=250: xs.append(x); ys.append(y)
if not xs: sys.exit('no selection found')
print((min(xs)+max(xs))//2, (min(ys)+max(ys))//2)
