import javax.tools.ToolProvider;
import java.nio.file.*;
import java.util.*;
public class Compile {
 public static void main(String[] args) throws Exception {
  List<String> files=new ArrayList<>();files.add("-d");files.add(args[1]);
  try(var paths=Files.walk(Path.of(args[0]))){paths.filter(p->p.toString().endsWith(".java")&&!p.getFileName().toString().equals("Compile.java")).forEach(p->files.add(p.toString()));}
  int result=ToolProvider.getSystemJavaCompiler().run(null,null,null,files.toArray(new String[0]));if(result!=0)System.exit(result);
 }
}
