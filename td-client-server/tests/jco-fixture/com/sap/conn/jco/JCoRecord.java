package com.sap.conn.jco;
public class JCoRecord {
 public java.util.Map<String,String> values=new java.util.LinkedHashMap<>();
 public void setValue(String name,String value){values.put(name,value);}
 public String getString(String name){return values.get(name);}
}
